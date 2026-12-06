"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const playwrightPath = process.env.COIL_PLAYWRIGHT;
const chromiumPath = process.env.COIL_CHROMIUM;
if (!playwrightPath || !chromiumPath) throw new Error("Set COIL_PLAYWRIGHT and COIL_CHROMIUM to existing installations.");
const { chromium } = require(playwrightPath);

async function run() {
  const qa = path.join(__dirname, "qa");
  fs.mkdirSync(qa, { recursive: true });
  for (const key of ["TEMP", "TMP", "TMPDIR"]) process.env[key] = qa;
  const browser = await chromium.launchPersistentContext(path.join(qa, "browser-profile"), {
    executablePath: chromiumPath,
    headless: true,
    viewport: { width: 1440, height: 1050 },
    downloadsPath: qa,
    args: ["--disable-crash-reporter", "--disable-crashpad", "--disable-breakpad", "--disable-features=Crashpad", "--no-first-run"],
  });
  const page = browser.pages()[0] || await browser.newPage();
  const runtimeErrors = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  const input = (key) => page.locator("#" + key);
  const badge = page.locator("#validation-badge");
  const button = (target) => page.locator(`[data-export="${target}"]`);
  const visibleStatus = async (status) => {
    await page.waitForFunction((text) => document.querySelector("#validation-badge").textContent === text, status);
  };
  const generate = () => page.locator("#generate").click();
  const save = async (locator, name) => {
    const [download] = await Promise.all([page.waitForEvent("download"), locator.click()]);
    const filename = path.join(qa, name);
    await download.saveAs(filename);
    assert.ok(fs.statSync(filename).size > 100);
    return filename;
  };
  try {
    await page.goto(pathToFileURL(path.join(__dirname, "index.html")).href);
    await visibleStatus("几何检查通过");
    assert.equal(await input("periods").inputValue(), "1");
    assert.equal(await input("rotorFill").inputValue(), "50");
    assert.equal(await input("txTurns").inputValue(), "6");
    assert.equal(await input("statorOutline").inputValue(), "ring");
    assert.equal(await input("statorBoardOD").inputValue(), "88");
    assert.equal(await input("txStack").inputValue(), "double");
    assert.match(await input("tx-summary").textContent(), /顶层 3 匝 \+ 底层 3 匝/);
    assert.equal(await page.locator("#preview-layers input").count(), 4);
    assert.equal(await page.locator("#terminals span").count(), 6);
    if (await input("gap").count()) assert.equal(await input("gap").inputValue(), "1");
    await page.locator('[data-view="both"]').click();
    assert.ok(await page.locator("#preview-angle").isVisible());
    const before = await page.locator("#drawing").evaluate((canvas) => canvas.toDataURL());
    await input("preview-angle").fill("76");
    assert.equal(await input("angle-value").textContent(), "76°");
    assert.ok(await page.locator("#drawing").evaluate((canvas, previous) => canvas.toDataURL() !== previous, before), "Rotating the preview must change the drawing");
    await page.locator("#zoom-in").click();
    await page.locator("#fit").click();
    await page.locator("#preview-layers input").first().uncheck();
    assert.equal(await page.locator("#preview-layers input").first().isChecked(), false);
    await page.locator("#preview-layers input").first().check();
    await page.locator('[data-view="stator"]').click();
    assert.match(await input("outer-band").textContent(), /9 mm/);
    const baseDrawing = await input("drawing").evaluate(canvas => canvas.toDataURL());
    await input("preview-winding").selectOption("cos");
    assert.ok(await input("drawing").evaluate((canvas, previous) => canvas.toDataURL() !== previous, baseDrawing), "COS filter must change the drawing");
    await input("preview-winding").selectOption("all");
    await input("statorBoardOD").fill("92");
    assert.ok(await button("stator-kicad").isDisabled());
    await page.waitForFunction(before => document.querySelector("#drawing").toDataURL() !== before, baseDrawing);
    await visibleStatus("几何检查通过");
    assert.match(await input("outer-band").textContent(), /11 mm/);
    await input("statorBoardOD").fill("88");
    await visibleStatus("几何检查通过");

    await save(button("stator-kicad"), "ui-stator.zip");
    await save(button("rotor-kicad"), "ui-rotor.zip");
    await save(button("stator-gerber"), "ui-stator-gerber.zip");
    await save(button("rotor-gerber"), "ui-rotor-gerber.zip");
    await save(button("stator-dxf"), "ui-stator.dxf");
    await save(button("rotor-dxf"), "ui-rotor.dxf");
    const json = await save(input("save-config"), "ui-config.json");
    const defaultFile = JSON.parse(fs.readFileSync(json, "utf8"));
    assert.equal(defaultFile.version, 2);
    assert.equal(defaultFile.config.periods, 1);
    assert.equal(defaultFile.config.statorBoardOD, 88);

    await input("id").fill("90");
    assert.equal(await badge.textContent(), "参数待检查");
    assert.ok(await button("stator-kicad").isDisabled());
    await visibleStatus("需调整参数");
    assert.ok(await button("rotor-kicad").isDisabled());
    await input("config-file").setInputFiles(json);
    await visibleStatus("几何检查通过");
    assert.equal(await input("id").inputValue(), "41");

    await input("layers").selectOption("2");
    await visibleStatus("几何检查通过");
    assert.equal(await page.locator("#preview-layers input").count(), 2);
    await save(button("stator-kicad"), "ui-2l-stator.zip");
    await save(button("stator-gerber"), "ui-2l-stator-gerber.zip");
    await save(button("stator-dxf"), "ui-2l-stator.dxf");

    await input("layers").selectOption("6");
    await input("periods").fill("5");
    await input("rotorShape").selectOption("tapered");
    await generate();
    await visibleStatus("几何检查通过");
    assert.equal(await page.locator("#preview-layers input").count(), 6);
    assert.match(await input("counts").textContent(), /5 块靶铜/);

    await input("rxTracks").selectOption("2");
    assert.ok(await input("rxBand").isDisabled());
    await input("periods").fill("8");
    await input("rotorShape").selectOption("sector");
    await page.getByText("安装孔、固定耳与靶板相位", { exact: true }).click();
    assert.ok(await input("earAngle").isDisabled());
    await input("statorMountPhase").fill("27");
    await input("rotorPhase").fill("37");
    await generate();
    await visibleStatus("几何检查通过");
    assert.match(await input("counts").textContent(), /9 块靶铜/);
    assert.equal(await page.locator("#terminals span").count(), 10);
    await save(button("stator-kicad"), "ui-dual-stator.zip");
    await save(button("rotor-kicad"), "ui-dual-rotor.zip");
    await save(button("stator-gerber"), "ui-dual-stator-gerber.zip");
    await save(button("rotor-gerber"), "ui-dual-rotor-gerber.zip");
    await save(button("stator-dxf"), "ui-dual-stator.dxf");
    await save(button("rotor-dxf"), "ui-dual-rotor.dxf");

    await input("reset").click();
    await visibleStatus("几何检查通过");
    const baseline = await input("drawing").evaluate(canvas => canvas.toDataURL());
    await input("txStack").selectOption("single");
    await input("txLeadAngle").fill("245");
    await input("cosLeadAngle").fill("20");
    await input("sinLeadAngle").fill("110");
    await visibleStatus("几何检查通过");
    assert.ok(await input("drawing").evaluate((canvas, previous) => canvas.toDataURL() !== previous, baseline), "Custom lead angles must change the drawing");
    const customJson = await save(input("save-config"), "ui-custom-config.json");
    const customFile = JSON.parse(fs.readFileSync(customJson, "utf8"));
    assert.equal(customFile.config.txStack, "single");
    assert.equal(customFile.config.txLeadAngle, 245);
    assert.equal(customFile.config.cosLeadAngle, 20);
    assert.equal(customFile.config.sinLeadAngle, 110);
    await save(button("stator-kicad"), "ui-custom-stator.zip");
    await save(button("stator-gerber"), "ui-custom-stator-gerber.zip");
    await save(button("stator-dxf"), "ui-custom-stator.dxf");
    await input("config-file").setInputFiles(customJson);
    await visibleStatus("几何检查通过");
    assert.match(await input("tx-summary").textContent(), /顶层 6 匝/);
    await input("statorOutline").selectOption("ears");
    assert.ok(await input("earAngle").isEnabled());
    await visibleStatus("几何检查通过");
    assert.ok(await input("outer-band").isHidden());
    await input("config-file").setInputFiles({
      name: "旧版参数.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ version: 1, config: { od: 70, id: 41 } })),
    });
    await visibleStatus("几何检查通过");
    assert.equal(await input("txStack").inputValue(), "single");
    assert.equal(await input("statorOutline").inputValue(), "ears");
    await input("reset").click();
    await visibleStatus("几何检查通过");
    await page.locator('[data-view="stator"]').click();
    await page.locator("#mounting").locator("..").evaluate(details => { details.open = false; });
    await page.screenshot({ path: path.join(qa, "软件预览.png"), fullPage: true });
    await input("rxLeadMode").selectOption("custom");
    await input("txLeadAngle").fill("25");
    await input("cosLeadAngle").fill("42");
    await input("sinLeadAngle").fill("60");
    await visibleStatus("几何检查通过");
    assert.match(await input("rx-summary").textContent(), /RX 绕组接缝 2\.33°/);
    const compactConfig = await save(input("save-config"), "ui-compact-config.json");
    assert.equal(JSON.parse(fs.readFileSync(compactConfig, "utf8")).config.rxLeadMode, "custom");
    await save(button("stator-kicad"), "ui-compact-stator.zip");
    await save(button("stator-gerber"), "ui-compact-stator-gerber.zip");
    await save(button("stator-dxf"), "ui-compact-stator.dxf");

    const oldParams = fs.readdirSync(path.join(__dirname, "示例")).find(name => name.startsWith("默认-") && name.endsWith("参数.json"));
    await input("config-file").setInputFiles(path.join(__dirname, "示例", oldParams));
    await visibleStatus("几何检查通过");
    assert.equal(await input("rxMainLayers").inputValue(), "adjacent");
    const initialBoard = await save(button("stator-kicad"), "ui-simulation-before.zip");
    await input("sim-layout").selectOption("dual");
    await input("sim-poles-inner").fill("31");
    await input("sim-poles-outer").fill("32");
    await input("sim-angle-number").fill("144");
    const simText = (id, expected) => page.waitForFunction(([id, expected]) => document.querySelector(`#${id}`).textContent === expected, [id, expected]);
    await simText("sim-decoded", "144.00°");
    await simText("sim-error", "0.00°");
    await simText("angle-value", "144°");
    assert.equal(await page.locator('[data-view="both"]').getAttribute("aria-pressed"), "true");
    await input("sim-direction").selectOption("-1");
    await input("sim-step").click();
    await simText("sim-true", "143.00°");
    await input("sim-play").click();
    await page.waitForFunction(() => document.querySelector("#sim-angle-number").valueAsNumber < 142.9);
    await input("sim-play").click();
    await input("sim-poles-inner").fill("6");
    await input("sim-poles-outer").fill("8");
    await page.waitForFunction(() => document.querySelector("#sim-status").textContent.includes("2 个等价机械角"));
    await simText("sim-decoded", "—");
    await input("sim-mode").selectOption("geometry");
    assert.equal(await page.locator("#sim-readings tr").count(), 1);
    assert.ok(await input("sim-layout").isDisabled());
    assert.equal(await input("periods").inputValue(), "1");
    const finalBoard = await save(button("stator-kicad"), "ui-simulation-after.zip");
    assert.deepEqual(fs.readFileSync(finalBoard), fs.readFileSync(initialBoard), "仿真不能改变制板文件");

    await input("sinLeadAngle").fill("22");
    await input("txLeadAngle").fill("-22");
    await input("rxMainLayers").selectOption("outer");
    await visibleStatus("几何检查通过");
    assert.match(await input("rx-summary").textContent(), /顶层 \+ 底层/);
    const outerConfig = await save(input("save-config"), "ui-outer-rx-config.json");
    assert.equal(JSON.parse(fs.readFileSync(outerConfig, "utf8")).config.rxMainLayers, "outer");

    await input("reset").click();
    await input("od").fill("65");
    await input("rotorOD").fill("65");
    await input("rxLeadMode").selectOption("custom");
    await input("txLeadAngle").fill("25");
    await input("cosLeadAngle").fill("42");
    await input("sinLeadAngle").fill("65");
    await visibleStatus("几何检查通过");
    await page.locator('[data-view="both"]').click();
    const rxOnly = await input("drawing").evaluate(canvas => canvas.toDataURL());
    await input("rotorCoverage").selectOption("tx-rx");
    await visibleStatus("几何检查通过");
    assert.ok(await input("drawing").evaluate((canvas, previous) => canvas.toDataURL() !== previous, rxOnly));
    const txCoverageConfig = await save(input("save-config"), "ui-coverage-65-config.json");
    for (const part of ["stator", "rotor"]) {
      await save(button(part + "-kicad"), "ui-coverage-65-" + part + ".zip");
      await save(button(part + "-gerber"), "ui-coverage-65-" + part + "-gerber.zip");
      await save(button(part + "-dxf"), "ui-coverage-65-" + part + ".dxf");
    }
    await input("config-file").setInputFiles(txCoverageConfig);
    await visibleStatus("几何检查通过");
    assert.equal(await input("rotorCoverage").inputValue(), "tx-rx");

    await input("reset").click();
    await page.locator('[data-view="stator"]').click();
    await input("mounting").locator("..").evaluate(details => { details.open = true; });
    const perimeterConfig = {
      od: 67, id: 41, statorOutline: "ring", statorBoardOD: 85, rotorOD: 75, rotorID: 41, layers: 4,
      rxTracks: 1, rxBand: "full", rxMainLayers: "adjacent", periods: 1, txTurns: 6, txPosition: "outer", txStack: "double",
      rotorCoverage: "tx-rx", txLeadAngle: 10, cosLeadAngle: 0, sinLeadAngle: -10, rxLeadMode: "auto",
      statorMountCount: 2, statorMountPCD: 80, statorMountDiameter: 3.1, statorMountPhase: 90,
      rotorMountCount: 2, rotorMountPCD: 70, rotorMountDiameter: 2.1, rotorMountPhase: 0,
    };
    for (const [key, value] of Object.entries(perimeterConfig)) {
      if (await input(key).evaluate(element => element.tagName === "SELECT")) await input(key).selectOption(String(value));
      else await input(key).fill(String(value));
    }
    await visibleStatus("几何检查通过");
    const localTerminals = await input("drawing").evaluate(canvas => canvas.toDataURL());
    await input("leadPlacement").selectOption("perimeter");
    await visibleStatus("几何检查通过");
    assert.match(await input("outer-band").textContent(), /外圈焊盘中心半径 \d+(?:\.\d+)? mm/);
    assert.deepEqual(
      (await page.locator("#terminals span").allTextContents()).sort(),
      ["IN0N", "IN0P", "IN1N", "IN1P", "LCIN", "LCOUT"]
    );
    const perimeterTerminals = await input("drawing").evaluate(canvas => canvas.toDataURL());
    assert.notEqual(perimeterTerminals, localTerminals);
    await input("sinLeadAngle").fill("-20");
    assert.ok(await button("stator-kicad").isDisabled());
    await visibleStatus("几何检查通过");
    assert.notEqual(await input("drawing").evaluate(canvas => canvas.toDataURL()), perimeterTerminals,
      "Changing the handoff angle must update the perimeter preview");
    await input("sinLeadAngle").fill("-10");
    await visibleStatus("几何检查通过");
    const perimeterJson = await save(input("save-config"), "ui-perimeter-config.json");
    const savedPerimeter = JSON.parse(fs.readFileSync(perimeterJson, "utf8")).config;
    for (const [key, value] of Object.entries({...perimeterConfig, leadPlacement: "perimeter"})) {
      assert.equal(savedPerimeter[key], value, key);
    }
    await input("leadPlacement").selectOption("local");
    await input("config-file").setInputFiles(perimeterJson);
    await visibleStatus("几何检查通过");
    assert.equal(await input("leadPlacement").inputValue(), "perimeter");
    assert.equal(await input("sinLeadAngle").inputValue(), "-10");
    await input("drawing").screenshot({ path: path.join(qa, "ui-perimeter-preview.png") });
    for (const part of ["stator", "rotor"]) {
      await save(button(part + "-kicad"), "ui-perimeter-" + part + ".zip");
      await save(button(part + "-gerber"), "ui-perimeter-" + part + "-gerber.zip");
      await save(button(part + "-dxf"), "ui-perimeter-" + part + ".dxf");
    }
    await input("periods").fill("8");
    await visibleStatus("几何检查通过");
    assert.match(await input("rx-summary").textContent(), /波峰、波谷换层/);
    await save(input("save-config"), "ui-extrema-config.json");
    await input("drawing").screenshot({ path: path.join(qa, "ui-extrema-preview.png") });
    for (const part of ["stator", "rotor"]) {
      await save(button(part + "-kicad"), "ui-extrema-" + part + ".zip");
      await save(button(part + "-gerber"), "ui-extrema-" + part + "-gerber.zip");
      await save(button(part + "-dxf"), "ui-extrema-" + part + ".dxf");
    }
    await input("periods").fill("1");
    await input("txLeadAngle").fill("4.4");
    await input("sinLeadAngle").fill("-4.4");
    await visibleStatus("几何检查通过");
    await save(input("save-config"), "ui-dense-config.json");
    await save(button("stator-kicad"), "ui-dense-stator.zip");
    await save(button("stator-gerber"), "ui-dense-stator-gerber.zip");
    await save(button("stator-dxf"), "ui-dense-stator.dxf");
    await page.setViewportSize({ width: 390, height: 830 });
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.ok(fits, "页面不应出现横向溢出");
    assert.deepEqual(runtimeErrors, []);
    console.log("Browser passed: preview and exports, alternate RX layers, perimeter angle changes and config reload, custom 31/32 and ambiguous 6/8 simulation, reverse playback, unchanged PCB bytes during simulation, and narrow layout.");
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
