param(
    [switch]$Headless
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Test-PrivateIpv4 {
    param(
        [Parameter(Mandatory = $true)]
        [string]$IpAddress
    )

    $parts = $IpAddress.Split(".")
    if ($parts.Length -ne 4) {
        return $false
    }

    $octets = New-Object int[] 4
    for ($i = 0; $i -lt 4; $i++) {
        $parsed = 0
        if (-not [int]::TryParse($parts[$i], [ref]$parsed)) {
            return $false
        }
        if ($parsed -lt 0 -or $parsed -gt 255) {
            return $false
        }
        $octets[$i] = $parsed
    }

    if ($octets[0] -eq 10) {
        return $true
    }
    if ($octets[0] -eq 172 -and $octets[1] -ge 16 -and $octets[1] -le 31) {
        return $true
    }
    if ($octets[0] -eq 192 -and $octets[1] -eq 168) {
        return $true
    }
    return $false
}

function Get-PrivateLanIpv4 {
    if (Get-Command Get-NetRoute -ErrorAction SilentlyContinue) {
        $defaultRoutes = @(
            Get-NetRoute -DestinationPrefix "0.0.0.0/0" -ErrorAction SilentlyContinue |
                Sort-Object -Property RouteMetric, InterfaceMetric
        )

        foreach ($route in $defaultRoutes) {
            if ($null -eq $route) {
                continue
            }
            $ips = @(
                Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue
            )
            foreach ($entry in $ips) {
                if ($null -ne $entry -and -not [string]::IsNullOrWhiteSpace($entry.IPAddress)) {
                    if (Test-PrivateIpv4 -IpAddress $entry.IPAddress) {
                        return $entry.IPAddress
                    }
                }
            }
        }
    }

    if (Get-Command Get-NetIPAddress -ErrorAction SilentlyContinue) {
        $candidates = @(
            Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                Where-Object {
                    $null -ne $_ -and
                    -not [string]::IsNullOrWhiteSpace($_.IPAddress) -and
                    (Test-PrivateIpv4 -IpAddress $_.IPAddress) -and
                    $_.InterfaceAlias -notmatch "Loopback|vEthernet|WSL|VirtualBox|VMware"
                }
        )

        if ($candidates.Count -gt 0) {
            return $candidates[0].IPAddress
        }
    }

    try {
        $dnsIps = @(
            [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
                Where-Object { $null -ne $_ -and $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork }
        )

        foreach ($addr in $dnsIps) {
            if ($null -eq $addr) {
                continue
            }
            $ipText = $addr.IPAddressToString
            if (Test-PrivateIpv4 -IpAddress $ipText) {
                return $ipText
            }
        }
    } catch {
        return $null
    }

    return $null
}

function Get-ConfiguredPort {
    $dataDir = if (-not [string]::IsNullOrWhiteSpace($env:URC_DATA_DIR)) {
        $env:URC_DATA_DIR
    } elseif (-not [string]::IsNullOrWhiteSpace($env:APPDATA)) {
        Join-Path $env:APPDATA "UniversalRemote"
    } else {
        Join-Path $HOME "AppData\Roaming\UniversalRemote"
    }

    $configPath = Join-Path $dataDir "config.json"
    if (Test-Path -LiteralPath $configPath) {
        try {
            $raw = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($null -ne $raw -and $null -ne $raw.PSObject.Properties["port"]) {
                $portNum = [int]$raw.port
                if ($portNum -ge 1 -and $portNum -le 65535) {
                    return $portNum
                }
            }
        } catch {
            Write-Warning "Could not read port from $configPath; defaulting to 8765."
        }
    }

    return 8765
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$webDir = Join-Path $repoRoot "web"
$venvPython = Join-Path $repoRoot "host\.venv\Scripts\python.exe"
$webNodeModules = Join-Path $webDir "node_modules"

if (-not (Test-Path -LiteralPath $venvPython)) {
    throw "Python virtual environment not found at '$venvPython'. Run: python -m venv host/.venv; host/.venv/Scripts/pip install -e 'host[dev]'"
}

if (-not (Test-Path -LiteralPath $webNodeModules)) {
    throw "Web dependencies not installed at '$webNodeModules'. Run: npm --prefix web ci"
}

Write-Host "[1/2] Building web PWA into host/universal_remote/static/..." -ForegroundColor Cyan
& npm --prefix $webDir run build
if ($LASTEXITCODE -ne 0) {
    throw "Web production build failed with exit code $LASTEXITCODE."
}

$port = Get-ConfiguredPort
$lanIp = Get-PrivateLanIpv4

Write-Host ""
Write-Host "[2/2] Starting Universal PC Remote Host..." -ForegroundColor Cyan
if ($null -ne $lanIp) {
    Write-Host "  iPhone / LAN URL : http://${lanIp}:${port}" -ForegroundColor Green
} else {
    Write-Warning "No active private LAN IPv4 address detected. Check that Wi-Fi/Ethernet is connected."
}
Write-Host "  Localhost URL    : http://127.0.0.1:${port}" -ForegroundColor Gray
Write-Host "  Note: If prompted by Windows Defender Firewall, allow access on Private networks only." -ForegroundColor Yellow
if ($Headless) {
    Write-Host "  Mode             : Headless terminal (--headless). Press Ctrl+C to stop."
} else {
    Write-Host "  Mode             : System Tray UI (right-click tray icon -> Quit, or press Ctrl+C)."
}
Write-Host ""

if ($Headless) {
    & $venvPython -m universal_remote.main --headless
} else {
    & $venvPython -m universal_remote.main
}
exit $LASTEXITCODE
