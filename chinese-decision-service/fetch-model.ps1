$ErrorActionPreference = 'Stop'
$base = 'https://hf-mirror.com/quincyqiang/chinese-decision-0.8b/resolve/main'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$files = @(
    'config.json'
    'decision_config.json'
    'generation_config.json'
    'tokenizer.json'
    'tokenizer_config.json'
    'chat_template.jinja'
    'model.safetensors'
)
foreach ($file in $files) {
    $target = Join-Path $root (Join-Path 'models/chinese-decision-0.8b' $file)
    New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
    if (Test-Path $target) { continue }
    Write-Host "downloading $file"
    Invoke-WebRequest -Uri "$base/$file" -OutFile $target -TimeoutSec 3600
}
