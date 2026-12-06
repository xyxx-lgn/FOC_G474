$ErrorActionPreference = 'Stop'

try {
    $entryPath = Join-Path $PSScriptRoot 'index.html'
    if (-not (Test-Path -LiteralPath $entryPath -PathType Leaf)) {
        throw 'index.html is missing. Keep the launcher and generator files in the same folder.'
    }

    $installRoots = @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LocalAppData)
    $appPath = $null
    foreach ($relativePath in @('Microsoft\Edge\Application\msedge.exe', 'Google\Chrome\Application\chrome.exe')) {
        foreach ($installRoot in $installRoots) {
            if (-not $installRoot) { continue }
            $candidate = Join-Path $installRoot $relativePath
            if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                $appPath = $candidate
                break
            }
        }
        if ($appPath) { break }
    }
    if (-not $appPath) {
        throw 'Microsoft Edge or Google Chrome could not be found.'
    }

    $profile = Join-Path $PSScriptRoot '.coil-app-profile'
    $tempFolder = Join-Path $profile 'temp'
    [void][IO.Directory]::CreateDirectory($tempFolder)
    $env:TEMP = $tempFolder
    $env:TMP = $tempFolder
    $entryUrl = ([Uri]$entryPath).AbsoluteUri
    $arguments = @(
        ('--app="{0}?desktop=1"' -f $entryUrl),
        ('--user-data-dir="{0}"' -f $profile),
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-crash-reporter'
    )
    Start-Process -FilePath $appPath -ArgumentList $arguments -WorkingDirectory $PSScriptRoot
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
