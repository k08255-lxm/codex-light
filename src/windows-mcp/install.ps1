param([Parameter(Mandatory=$true)][string]$Destination)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12

function Install-WindowsMcpRuntime {
    $bootstrap=Join-Path $Destination 'uv.whl'
    $uv=Join-Path $Destination 'uv.exe'
    $env:UV_CACHE_DIR=Join-Path $Destination 'cache'
    $env:UV_PYTHON_INSTALL_DIR=Join-Path $Destination 'python'
    $env:UV_PYTHON_BIN_DIR=Join-Path $Destination 'bin'
    $env:UV_NO_CONFIG='1'
    $env:UV_INDEX_URL='https://pypi.org/simple'
    $env:UV_EXTRA_INDEX_URL=$null
    $env:UV_INDEX=$null
    $env:UV_OFFLINE=$null
    $url='https://files.pythonhosted.org/packages/59/e9/646732e4df8bf1bae092fc6ec6ba7342e761765e21be7abc9407d55d7212/uv-0.13.13-py3-none-win_amd64.whl'
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $bootstrap -TimeoutSec 90
    if ((Get-FileHash -LiteralPath $bootstrap).Hash -ne '1EA07F3B99C765389A9373B132D221DA89FE592571A10C561A7F0571C5A2292F') { throw 'uv checksum mismatch' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive=[IO.Compression.ZipFile]::OpenRead($bootstrap)
    try {
        $entry=@($archive.Entries | Where-Object { $_.Name -ceq 'uv.exe' })
        if ($entry.Count -ne 1) { throw 'uv executable missing' }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry[0],$uv,$true)
    } finally { $archive.Dispose() }
    $venv=Join-Path $Destination 'venv'
    $python=Join-Path $venv 'Scripts\python.exe'
    & $uv venv --allow-existing --managed-python --python 3.14.10 $venv
    if ($LASTEXITCODE) { throw 'Python installation failed' }
    & $uv pip install --python $python --only-binary ':all:' --require-hashes --requirements (Join-Path $PSScriptRoot 'requirements-win-x64.txt')
    if ($LASTEXITCODE) { throw 'Windows-MCP dependency installation failed' }
    & $python -I -c "from windows_mcp import __main__; from importlib.metadata import version; assert version('windows-mcp') == '0.9.1'"
    if ($LASTEXITCODE) { throw 'Windows-MCP verification failed' }
    # Clean only the cache under Destination; keep the venv and its interpreter.
    & $uv cache clean
    if ($LASTEXITCODE) { Write-Warning 'Installation completed; uv cache cleanup was incomplete.' }
    Remove-Item -LiteralPath $bootstrap,$uv -Force
}

# Separate CodeCang windows can start concurrently. Windows releases this mutex
# even if the desktop process and its installer are terminated during an update.
$digest=[Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes([IO.Path]::GetFullPath($Destination).ToUpperInvariant()))
$mutex=[Threading.Mutex]::new($false,('Local\CodeCangWindowsMcp-'+[BitConverter]::ToString($digest)))
try {
    try { $owned=$mutex.WaitOne([TimeSpan]::FromMinutes(9)) }
    catch [Threading.AbandonedMutexException] { $owned=$true }
    if (!$owned) { throw 'Another Windows-MCP installation is still running' }
    $marker=Join-Path $Destination 'installed'
    if ((Test-Path -LiteralPath $marker) -and (Test-Path -LiteralPath (Join-Path $Destination 'venv\Scripts\python.exe'))) { return }
    if (Test-Path -LiteralPath $marker) { Remove-Item -LiteralPath $marker }
    Install-WindowsMcpRuntime
    [IO.File]::WriteAllText($marker,'0.9.1')
} finally {
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
