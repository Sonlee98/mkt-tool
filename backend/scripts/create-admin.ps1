param([Parameter(Mandatory=$true)][string]$Username)
$ErrorActionPreference='Stop'
$secret=Read-Host 'Mat khau quan tri (12-256 ky tu)' -AsSecureString
$pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $OutputEncoding=[Text.UTF8Encoding]::new($false)
    [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) | & .\node_modules\.bin\tsx.cmd src/createAdmin.ts $Username
    if ($LASTEXITCODE -ne 0) {throw 'Khong tao duoc tai khoan.'}
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    $secret.Dispose()
    Pop-Location
}
