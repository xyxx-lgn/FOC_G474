"""Check browser downloads and convert their KiCad projects with installed EasyEDA Pro."""

import json
import math
import os
from collections import Counter, defaultdict
from pathlib import Path
import re
import subprocess
import sys
from zipfile import ZipFile


QA = Path(__file__).resolve().parent / "qa"
CAD_ORIGIN = 100.0
MIL_PER_MM = 1 / 0.0254
MASK_EXPANSION = 0.05
NUMBER = r"[-+]?\d+(?:\.\d+)?"
XY = rf"({NUMBER}) ({NUMBER})"


def close_point(actual, expected, tol=0.000002):
    return math.dist(actual, expected) <= tol


def coordinates_in_file(raw, pattern):
    return [tuple(map(float, match)) for match in re.findall(pattern, raw)]


def kicad_layer(index, count):
    if index == 0:
        return "F.Cu"
    if index == count - 1:
        return "B.Cu"
    return f"In{index}.Cu"


def native_layer(index, count):
    if index == 0:
        return 1
    if index == count - 1:
        return 2
    return 14 + index


def terminal_shape(pad):
    if pad.get("shape") == "roundrect":
        return "roundrect", pad["width"], pad["height"], pad.get("cornerRadius", 0.225)
    return "circle", pad["diameter"], pad["diameter"], 0


def verify_kicad(name, board):
    with ZipFile(QA / f"{name}.zip") as archive:
        assert archive.testzip() is None
        raw = archive.read(next(n for n in archive.namelist() if n.endswith(".kicad_pcb"))).decode()
    layers = re.findall(r"^\s*\(\d+ ([A-Za-z0-9.]+\.Cu) signal\)$", raw, flags=re.M)
    assert layers == [kicad_layer(i, board["layers"]) for i in range(board["layers"])]
    assert raw.count("(segment ") == segment_count(board)
    assert raw.count("(via ") == len(board["vias"])
    terminals = re.findall(rf"\(module CoilTerminal \(layer F\.Cu\) \(at {XY}\)(.*?)^  \)$", raw, flags=re.M | re.S)
    assert len(terminals) == len(board["pads"])
    for pad in board["pads"]:
        expected = (CAD_ORIGIN + pad["x"], CAD_ORIGIN - pad["y"])
        _, _, footprint = next(row for row in terminals if close_point(tuple(map(float, row[:2])), expected))
        shape, width, height, corner = terminal_shape(pad)
        sizes = re.search(rf"\(pad 1 smd {shape} \(at 0 0\) \(size {XY}\) \(layers F\.Cu F\.Mask\)", footprint)
        assert sizes and close_point(tuple(map(float, sizes.groups())), (width, height)), (name, pad["label"], shape)
        if shape == "roundrect":
            ratio = re.search(rf"\(roundrect_rratio ({NUMBER})\)", footprint)
            assert ratio and abs(float(ratio[1]) - corner / min(width, height)) < 1e-6
        assert f'(fp_text value "{pad["label"]}"' in footprint
        assert re.search(rf'\(net \d+ "{re.escape(pad["net"])}"\)', footprint)
    assert raw.count("np_thru_hole") == len(board["holes"])
    assert raw.count("(gr_poly ") == len(board["regions"])
    for feature, pattern in [
        ("vias", rf"\(via \(at {XY}\)"),
        ("holes", rf"\(module MountingHole \(layer F\.Cu\) \(at {XY}\)"),
        ("pads", rf"\(module CoilTerminal \(layer F\.Cu\) \(at {XY}\)"),
    ]:
        actual = coordinates_in_file(raw, pattern)
        assert len(actual) == len(board[feature]), (name, feature, len(actual))
        for expected in board[feature]:
            point = (CAD_ORIGIN + expected["x"], CAD_ORIGIN - expected["y"])
            assert any(close_point(p, point) for p in actual), (name, feature, point)
    if not board.get("outline"):
        circles = coordinates_in_file(
            raw, rf"\(gr_circle \(center {XY}\) \(end {XY}\) \(layer Edge\.Cuts\)"
        )
        radii = [board["od"] / 2] + ([board["id"] / 2] if board["id"] else [])
        expected = [(CAD_ORIGIN, CAD_ORIGIN, CAD_ORIGIN + r, CAD_ORIGIN) for r in radii]
        assert len(circles) == len(expected), (name, circles)
        assert all(close_point(c, reference) for c, reference in zip(circles, expected)), name
    if board["regions"]:
        x, y = board["regions"][0]["points"][0]
        first_vertex = coordinates_in_file(raw, rf"\(gr_poly \(pts \(xy {XY}\)")[0]
        assert close_point(first_vertex, (CAD_ORIGIN + x, CAD_ORIGIN - y))


def segment_count(board):
    return sum(sum(a != b for a, b in zip(track["points"], track["points"][1:])) for track in board["tracks"])


def verify_native_segments(board, tracks):
    def cell(point):
        return tuple(math.floor(coord * 1000) for coord in point)

    expected = []
    buckets = defaultdict(list)
    for trace in board["tracks"]:
        net = trace["net"]
        layer = native_layer(trace["layer"], board["layers"])
        for a, b in zip(trace["points"], trace["points"][1:]):
            if a != b:
                for point in (a, b):
                    buckets[(net, layer, *cell(point))].append(len(expected))
                expected.append((a, b, trace["width"]))
    matched = set()
    for _, _, _, net, layer, ax, ay, bx, by, width, *_ in tracks:
        a = (ax / MIL_PER_MM - CAD_ORIGIN, ay / MIL_PER_MM + CAD_ORIGIN)
        b = (bx / MIL_PER_MM - CAD_ORIGIN, by / MIL_PER_MM + CAD_ORIGIN)
        x, y = cell(a)
        candidates = {i for dx in (-1, 0, 1) for dy in (-1, 0, 1)
                      for i in buckets[(net, layer, x + dx, y + dy)] if i not in matched}
        for i in candidates:
            c, d, expected_width = expected[i]
            if abs(width / MIL_PER_MM - expected_width) > 0.000002:
                continue
            if ((close_point(a, c) and close_point(b, d)) or (close_point(a, d) and close_point(b, c))):
                matched.add(i)
                break
        else:
            raise AssertionError((net, layer, a, b, width / MIL_PER_MM))
    assert len(matched) == len(expected)


def verify_terminal_flashes(raw, pads, expansion):
    apertures = dict(re.findall(r"^%ADD(\d+)([^*]+)\*%$", raw, flags=re.M))
    flashes = {}
    selection = ""
    for line in raw.splitlines():
        match = re.fullmatch(r"D(\d+)\*", line)
        if match:
            selection = match[1]
        match = re.fullmatch(r"X(-?\d+)Y(-?\d+)D03\*", line)
        if match:
            flashes[tuple(map(int, match.groups()))] = apertures[selection]
    for pad in pads:
        center = tuple(round((CAD_ORIGIN + coord) * 1e6) for coord in (pad["x"], pad["y"]))
        shape, width, height, corner = terminal_shape(pad)
        width += 2 * expansion
        height += 2 * expansion
        if shape == "circle":
            assert flashes[center].startswith("C,")
            assert abs(float(flashes[center][2:]) - width) < 1e-6
            continue
        corner += expansion
        identifier = flashes[center]
        macro = re.search(rf"%AM{re.escape(identifier)}\*\n([^%]+)%", raw)
        assert macro, pad["label"]
        primitives = [tuple(map(float, row.split(","))) for row in macro[1].strip().rstrip("*").split("*\n")]
        bars = [row for row in primitives if row[0] == 21]
        circles = [row for row in primitives if row[0] == 1]
        assert len(bars) == 2 and len(circles) == 4, primitives
        assert all(bar[1] == 1 and bar[4:] == (0, 0, 0) for bar in bars)
        for expected in [(width - 2 * corner, height), (width, height - 2 * corner)]:
            assert any(close_point(bar[2:4], expected) for bar in bars), pad["label"]
        assert all(circle[1] == 1 and abs(circle[2] - 2 * corner) < 1e-6 and circle[5] == 0 for circle in circles)
        for x in [-1, 1]:
            for y in [-1, 1]:
                assert any(close_point(circle[3:5], (x * (width / 2 - corner), y * (height / 2 - corner)))
                           for circle in circles), pad["label"]


def verify_fab(name, board):
    with ZipFile(QA / f"{name}-gerber.zip") as archive:
        assert archive.testzip() is None
        files = archive.namelist()
        copper_layers = [n for n in files if re.search(r"\.(?:GTL|GBL|G\d+)$", n)]
        assert len(copper_layers) == board["layers"]
        for layer in copper_layers:
            raw = archive.read(layer).decode()
            flashes = {(int(x), int(y)) for x, y in re.findall(r"X(-?\d+)Y(-?\d+)D03\*", raw)}
            features = board["vias"] + (board["pads"] if layer.endswith(".GTL") else [])
            expected = {(round((CAD_ORIGIN + feature["x"]) * 1e6), round((CAD_ORIGIN + feature["y"]) * 1e6))
                        for feature in features}
            assert flashes == expected, (name, layer)
        for kind, features in [
            ("PTH", [{"x": via["x"], "y": via["y"], "diameter": via["drill"]} for via in board["vias"]]),
            ("NPTH", board["holes"]),
        ]:
            drill = f"Drill_{kind}_Through.DRL"
            assert (drill in files) == bool(features)
            if features:
                raw = archive.read(drill).decode()
                points = coordinates_in_file(raw, rf"X({NUMBER})Y({NUMBER})")
                assert len(points) == len(features)
                for feature in features:
                    assert any(close_point(p, (CAD_ORIGIN + feature["x"], CAD_ORIGIN + feature["y"])) for p in points)
        profile = archive.read("Gerber_BoardOutline.GKO").decode()
        outer_start = (round((CAD_ORIGIN + board["od"] / 2) * 1e6), round(CAD_ORIGIN * 1e6))
        if not board.get("outline"):
            assert f"X{outer_start[0]}Y{outer_start[1]}D02*" in profile
            assert f"I{round(board['od'] / 2 * 1e6)}J0D01*" in profile
        top = archive.read("Gerber_TopLayer.GTL").decode()
        mask = archive.read("Gerber_TopSolderMaskLayer.GTS").decode()
        verify_terminal_flashes(top, board["pads"], 0)
        verify_terminal_flashes(mask, board["pads"], MASK_EXPANSION)
        assert top.count("G36*") == len(board["regions"])
        if board["regions"]:
            x, y = board["regions"][0]["points"][0]
            assert f"X{round((CAD_ORIGIN + x) * 1e6)}Y{round((CAD_ORIGIN + y) * 1e6)}D02*" in top

    dxf = (QA / f"{name}.dxf").read_text(encoding="ascii")
    assert "\n9\n$INSUNITS\n70\n4\n" in dxf
    bores = re.findall(rf"\nCUTOUT\n100\nAcDbCircle\n10\n0\n20\n0\n30\n0\n40\n({NUMBER})", dxf)
    assert list(map(float, bores)) == ([board["id"] / 2] if board["id"] else [])
    if not board.get("outline"):
        outside = re.findall(rf"\nOUTLINE\n100\nAcDbCircle\n10\n0\n20\n0\n30\n0\n40\n({NUMBER})", dxf)
        assert list(map(float, outside)) == [board["od"] / 2]
    holes = coordinates_in_file(dxf, rf"\nNPTH\n100\nAcDbCircle\n10\n({NUMBER})\n20\n({NUMBER})")
    assert len(holes) == len(board["holes"])
    assert all(any(close_point(p, (hole["x"], hole["y"])) for p in holes) for hole in board["holes"])


def verify_native(name, board, converter, *, verify_segments=False):
    filename = f"eda-{name.removeprefix('ui-')}"
    params_file = QA / f"{filename}.json"
    result_file = QA / f"{filename}.epro"
    result_file.unlink(missing_ok=True)
    params = {
        "projectName": filename,
        "decodingOptions": {"decodingType": "kicad", "decodingFilePath": str(QA / f"{name}.zip")},
        "encodingOptions": {"encodingType": "easyeda-pro", "savingDirPath": str(QA), "savingFileName": filename},
    }
    params_file.write_text(json.dumps(params, ensure_ascii=False), encoding="utf-8")
    environment = dict(os.environ, TEMP=str(QA), TMP=str(QA), TMPDIR=str(QA))
    subprocess.run(["node", converter, "--cmd", "conversion", "--params-path", params_file],
                   check=True, cwd=QA, env=environment, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    with ZipFile(result_file) as archive:
        assert archive.testzip() is None
        raw = archive.read(next(n for n in archive.namelist() if n.endswith(".epcb"))).decode("utf-8-sig")
        footprint_pads = {
            Path(fn).stem: {row[1]: row for row in map(json.loads, archive.read(fn).decode("utf-8-sig").splitlines())
                            if row[0] == "PAD"}
            for fn in archive.namelist() if fn.endswith(".efoo")
        }
    rows = [json.loads(line) for line in raw.splitlines() if line.strip()]
    tracks = [row for row in rows if row[0] == "LINE"]
    assert len(tracks) == segment_count(board)
    expected_net_layers = Counter()
    for trace in board["tracks"]:
        expected_net_layers[(trace["net"], native_layer(trace["layer"], board["layers"]))] += sum(
            a != b for a, b in zip(trace["points"], trace["points"][1:])
        )
    assert Counter((row[3], row[4]) for row in tracks) == expected_net_layers
    if verify_segments:
        verify_native_segments(board, tracks)
    stack_copper = {row[1] for row in rows if row[0] == "LAYER_PHYS" and row[1] in {1, 2, *range(15, 31)}}
    assert stack_copper == {native_layer(layer, board["layers"]) for layer in range(board["layers"])}
    vias = [row for row in rows if row[0] == "VIA"]
    assert len(vias) == len(board["vias"])
    for via in board["vias"]:
        x, y = MIL_PER_MM * (CAD_ORIGIN + via["x"]), MIL_PER_MM * (-CAD_ORIGIN + via["y"])
        assert any(close_point(row[5:7], (x, y), 0.001) and
                   abs(row[7] / MIL_PER_MM - via["drill"]) < 0.00001 and
                   abs(row[8] / MIL_PER_MM - via["diameter"]) < 0.00001 for row in vias)
    pads = [row for row in rows if row[0] == "PAD_NET"]
    assert len([row for row in pads if row[3]]) == len(board["pads"])
    assert len([row for row in pads if not row[3]]) == len(board["holes"])
    components = {row[1]: row for row in rows if row[0] == "COMPONENT"}
    footprints = {row[3]: row[8] for row in rows if row[0] == "ATTR" and row[7] == "FootprintName"}
    component_names = {row[3]: row[8] for row in rows if row[0] == "ATTR" and row[7] == "Name"}
    for net, features in [(True, board["pads"]), (False, board["holes"])]:
        for feature in features:
            x, y = MIL_PER_MM * (CAD_ORIGIN + feature["x"]), MIL_PER_MM * (-CAD_ORIGIN + feature["y"])
            matches = [row for row in pads if bool(row[3]) == net and (not net or row[3] == feature["net"]) and
                       close_point(components[row[1]][4:6], (x, y), 0.001)]
            assert len(matches) == 1, (name, feature)
            if net:
                row = matches[0]
                assert component_names[row[1]] == feature["label"]
                native_pad = footprint_pads[footprints[row[1]]][row[4]]
                assert native_pad[4] == 1  # Top copper
                shape, width, height, corner = terminal_shape(feature)
                native_shape = native_pad[10]
                assert native_shape[0] == ("RECT" if shape == "roundrect" else "ELLIPSE")
                assert close_point(tuple(value / MIL_PER_MM for value in native_shape[1:3]), (width, height), 0.00001)
                if shape == "roundrect":
                    assert abs(native_shape[3] - 200 * corner / min(width, height)) < 0.001
    assert {row[6] for row in rows if row[0] == "STRING"} >= {pad["label"] for pad in board["pads"]}
    contours = [row for row in rows if row[0] == "POLY" and row[4] == 11]
    assert contours, "Board outline missing"
    if not board.get("outline"):
        assert len(contours) == 1
        outline = contours[0][6]
        assert outline.count("ARC") == 2
        assert abs((outline[0] - outline[4]) / MIL_PER_MM - board["od"]) < 0.001
    cutouts = [row for row in rows if row[0] == "FILL" and row[4] == 12]
    assert len(cutouts) == bool(board["id"])
    if cutouts:
        cutout = cutouts[0][7][0]
        assert cutout.count("ARC") == 2
        assert abs((cutout[0] - cutout[4]) / MIL_PER_MM - board["id"]) < 0.001
    fills = [row for row in rows if row[0] == "FILL" and row[4] == 1]
    assert len(fills) == len(board["regions"])
    if fills:
        x, y = board["regions"][0]["points"][0]
        assert close_point(fills[0][7][0][:2], ((CAD_ORIGIN + x) * MIL_PER_MM, (-CAD_ORIGIN + y) * MIL_PER_MM), 0.001)
    print(f"{name}: EasyEDA Pro {len(tracks)} segments, {len(vias)} plated vias, "
          f"{len(board['pads'])} terminals, {len(board['holes'])} NPTH, {len(fills)} copper fills.")


def verify_reference_exports(manifest, converter):
    script = r"""
const fs = require('node:fs');
const { toKiCadZip, toGerberZip, toDxf } = require('./exporters');
const manifest = JSON.parse(fs.readFileSync('qa/expected-boards.json', 'utf8'));
for (const variant of ['adjacent', 'outer']) {
  for (const [name, board] of Object.entries(manifest[`reference-one-pole-${variant}`])) {
    const base = `qa/ui-reference-${variant}-${name}`;
    fs.writeFileSync(`${base}.zip`, toKiCadZip([board]));
    fs.writeFileSync(`${base}-gerber.zip`, toGerberZip(board));
    fs.writeFileSync(`${base}.dxf`, toDxf(board));
  }
}
"""
    subprocess.run(["node", "-e", script], cwd=QA.parent, check=True)
    for variant in ["adjacent", "outer"]:
        for board_type, model in manifest[f"reference-one-pole-{variant}"].items():
            name = f"ui-reference-{variant}-{board_type}"
            verify_kicad(name, model)
            verify_fab(name, model)
            verify_native(name, model, converter, verify_segments=True)


if __name__ == "__main__":
    if len(sys.argv) not in [2, 3] or (len(sys.argv) == 3 and sys.argv[2] != "--reference-only"):
        sys.exit("Pass the path to the EasyEDA Pro convert-node-server.js, optionally followed by --reference-only.")
    manifest = json.loads((QA / "expected-boards.json").read_text(encoding="utf-8"))
    if len(sys.argv) == 3:
        verify_reference_exports(manifest, sys.argv[1])
        sys.exit(0)
    for prefix, key in [("ui-", "default"), ("ui-2l-", "two-layer"),
                        ("ui-dual-", "dual-asymmetric"), ("ui-custom-", "custom-leads"),
                        ("ui-compact-", "compact-leads"), ("ui-coverage-65-", "extend-to-tx-65"),
                        ("ui-perimeter-", "perimeter-user"), ("ui-extrema-", "perimeter-extrema"),
                        ("ui-dense-", "perimeter-dense")]:
        for board_type, model in manifest[key].items():
            file_prefix = prefix + board_type
            verify_kicad(file_prefix, model)
            verify_fab(file_prefix, model)
            verify_native(file_prefix, model, sys.argv[1])
    verify_reference_exports(manifest, sys.argv[1])
    print("Browser KiCad/Gerber/DXF downloads and EasyEDA Pro conversions passed.")
