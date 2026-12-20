param(
    [string]$Version = ""
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
if ([string]::IsNullOrWhiteSpace($Version)) {
    $Version = (Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json).version
}

$node = (Get-Command node).Source
$nodeVersion = (& $node -v).Trim().TrimStart("v")
if ([version]$nodeVersion -lt [version]"22.5") {
    throw "需要 Node.js 22.5+，当前为 $nodeVersion"
}

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (!(Test-Path $csc)) {
    throw "找不到 .NET Framework csc.exe：$csc"
}

$build = Join-Path $PSScriptRoot ".build"
$appStage = Join-Path $build "app"
$dist = Join-Path $root "dist"
$license = Join-Path $PSScriptRoot "NODE_LICENSE.txt"
$projectFile = Join-Path $PSScriptRoot "Program.cs"
$appZip = Join-Path $build "app.zip"
$output = Join-Path $dist ("JiangshiGame-v{0}-win-x64.exe" -f $Version)

if (!(Test-Path $license)) {
    throw "缺少 Node 许可证文件：$license"
}

Remove-Item $build -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $appStage, $dist | Out-Null

foreach ($item in @("server.js", "package.json", "README.md", "src", "public")) {
    Copy-Item (Join-Path $root $item) (Join-Path $appStage $item) -Recurse -Force
}

Compress-Archive -Path (Join-Path $appStage "*") -DestinationPath $appZip -Force

& $csc /nologo /target:exe /platform:x64 /optimize+ `
    "/out:$output" `
    /r:System.IO.Compression.dll `
    /r:System.IO.Compression.FileSystem.dll `
    "/resource:$appZip,app.zip" `
    "/resource:$node,node.exe" `
    "/resource:$license,LICENSE.node.txt" `
    $projectFile
if ($LASTEXITCODE -ne 0) {
    throw "csc 编译失败，退出码 $LASTEXITCODE"
}

$hash = (Get-FileHash $output -Algorithm SHA256).Hash.ToLowerInvariant()
$shaFile = $output + ".sha256"
Set-Content -Path $shaFile -Value ("{0}  {1}" -f $hash, (Split-Path $output -Leaf)) -Encoding ASCII

Write-Host "构建完成：$output"
Write-Host "SHA256：$hash"
Write-Host "Node.js：$nodeVersion"
