# Check the Windows ownership behavior required by private control files.
$ErrorActionPreference = 'Stop'
$probe = Join-Path ([IO.Path]::GetTempPath()) ('pakka-gate-owner-' + [guid]::NewGuid())
New-Item -ItemType Directory $probe | Out-Null
$file = Join-Path $probe 'control.json'
try {
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
  $directoryAcl = [Security.AccessControl.DirectorySecurity]::new()
  $directoryAcl.SetOwner($me)
  $directoryAcl.SetAccessRuleProtection($true,$false)
  foreach ($sid in @($me,$system)) {
    $directoryAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
  }
  Set-Acl -LiteralPath $probe -AclObject $directoryAcl
  [IO.File]::WriteAllText($file,'{}')
  $before = (Get-Acl -LiteralPath $file).GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $me.Value
  $fileAcl = [Security.AccessControl.FileSecurity]::new()
  $fileAcl.SetOwner($me)
  $fileAcl.SetAccessRuleProtection($true,$false)
  foreach ($sid in @($me,$system)) {
    $fileAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))
  }
  Set-Acl -LiteralPath $file -AclObject $fileAcl
  $after = (Get-Acl -LiteralPath $file).GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $me.Value
  Write-Output "Private file owner matches current user: inherited=$before; initialized=$after"
  if (!$after) { throw 'Executor cannot initialize private file ownership' }
} finally {
  if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
  Remove-Item -LiteralPath $probe
}
