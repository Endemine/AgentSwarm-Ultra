#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Swarm MCP - One-command setup script
.DESCRIPTION
    Installs dependencies, builds the project, validates config,
    and outputs the MCP client configuration snippet.
.PARAMETER ApiKey
    Anthropic API key (sk-ant-...). If omitted, reads from env:ANTHROPIC_API_KEY or prompts.
.PARAMETER OpenAiKey
    Optional OpenAI API key.
.PARAMETER OllamaUrl
    Ollama base URL (default: http://localhost:11434).
.PARAMETER SkipBuild
    Skip the TypeScript build step.
.PARAMETER DryRun
    Validate only - don't install or build.
#>

param(
    [string]$ApiKey,
    [string]$OpenAiKey,
    [string]$OllamaUrl = "http://localhost:11434",
    [switch]$SkipBuild,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ScriptDir

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  Swarm MCP - Setup" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# Step 1: Check Node.js
Write-Host "[1/4] Checking Node.js..." -ForegroundColor Yellow
try {
    $nodeVersion = node --version 2>&1
    Write-Host "  Node $nodeVersion detected" -ForegroundColor Green
} catch {
    Write-Host "  ERROR: Node.js not found. Install from https://nodejs.org (>=18)" -ForegroundColor Red
    exit 1
}

$nodeMajor = [int]($nodeVersion -replace 'v','' -replace '\..*','')
if ($nodeMajor -lt 18) {
    Write-Host "  WARNING: Node $nodeMajor detected. Recommend Node >= 18." -ForegroundColor Yellow
}

# Step 2: API Key
Write-Host "[2/4] Checking API keys..." -ForegroundColor Yellow

if (-not $ApiKey) { $ApiKey = $env:ANTHROPIC_API_KEY }
if (-not $OpenAiKey) { $OpenAiKey = $env:OPENAI_API_KEY }

if (-not $ApiKey) {
    $ApiKey = Read-Host "  Enter your Anthropic API key (or press Enter to skip)"
}

if ($ApiKey) {
    if ($ApiKey.Length -gt 10) {
        Write-Host "  Anthropic key: $($ApiKey.Substring(0,8))..." -ForegroundColor Green
    } else {
        Write-Host "  Anthropic key: present" -ForegroundColor Green
    }
} else {
    Write-Host "  WARNING: No Anthropic API key set. Only Ollama will be available." -ForegroundColor Yellow
    Write-Host '  Set with: $env:ANTHROPIC_API_KEY="sk-ant-..."' -ForegroundColor Yellow
}

if ($OpenAiKey) {
    if ($OpenAiKey.Length -gt 10) {
        Write-Host "  OpenAI key:    $($OpenAiKey.Substring(0,8))..." -ForegroundColor Green
    } else {
        Write-Host "  OpenAI key:    present" -ForegroundColor Green
    }
} else {
    Write-Host "  OpenAI key:    not set (optional)" -ForegroundColor DarkGray
}

# Step 3: Install & Build
if (-not $DryRun -and -not $SkipBuild) {
    Write-Host "[3/4] Installing dependencies..." -ForegroundColor Yellow
    npm install --no-audit --no-fund 2>&1 | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkGray }

    Write-Host "[4/4] Building TypeScript..." -ForegroundColor Yellow
    npx tsc 2>&1 | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  ERROR: Build failed. Check the errors above." -ForegroundColor Red
        exit 1
    }
    Write-Host "  Build successful" -ForegroundColor Green
} elseif ($DryRun) {
    Write-Host "[3/4] Skipping install (DryRun)" -ForegroundColor DarkGray
    Write-Host "[4/4] Skipping build (DryRun)" -ForegroundColor DarkGray
}

# Output config snippet
Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  Configuration Snippet" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

$scriptPath = (Resolve-Path "$ScriptDir\dist\index.js").Path -replace '\\','/'

$envLines = @()
if ($ApiKey) { $envLines += "        `"ANTHROPIC_API_KEY`": `"$ApiKey`"" }
if ($OpenAiKey) { $envLines += "        `"OPENAI_API_KEY`": `"$OpenAiKey`"" }
$envSection = ""
if ($envLines.Count -gt 0) {
    $envSection = "`n      `"env`": {" + ($envLines -join ",`n") + "`n      },"
}

Write-Host "{"
Write-Host '  "mcpServers": {'
Write-Host '    "swarm": {'
Write-Host '      "command": "node",'
Write-Host "      `"args`": [`"$scriptPath`"],$envSection"
Write-Host '    }'
Write-Host '  }'
Write-Host '}'

Write-Host ""
Write-Host "For opencode: add to ~/.config/opencode/opencode.json" -ForegroundColor DarkGray
Write-Host "For Claude Desktop: add to %APPDATA%\Claude\claude_desktop_config.json" -ForegroundColor DarkGray
Write-Host ""

if (-not $DryRun -and $ApiKey) {
    Write-Host "Quick test: run this in your MCP client to verify connectivity:" -ForegroundColor Cyan
    Write-Host "  swarm_status({listRuns: true})" -ForegroundColor White
    Write-Host ""
}

Write-Host "Setup complete!" -ForegroundColor Green
