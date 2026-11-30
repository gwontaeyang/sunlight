# Windows PowerShell 5.1. No credentials or paths are emitted. A non-zero exit is always a refusal.
$Target = $env:SUNLIGHT_ACL_TARGET
$Kind = $env:SUNLIGHT_ACL_KIND
if (-not $Target -or $Kind -notin @('directory','file')) { exit 1 }
$ErrorActionPreference = 'Stop'
try {
    $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $trusted = @($me.Value, 'S-1-5-18', 'S-1-5-32-544')
    if ($Kind -eq 'directory' -and -not [System.IO.Directory]::Exists($Target)) {
        $private = New-Object System.Security.AccessControl.DirectorySecurity
        $private.SetAccessRuleProtection($true, $false)
        $private.SetOwner($me)
        foreach ($sid in $trusted) {
            $identity = [System.Security.Principal.SecurityIdentifier]::new($sid)
            $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
                $identity, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')
            $private.AddAccessRule($rule)
        }
        [void][System.IO.Directory]::CreateDirectory($Target, $private)
    }
    $attr = [System.IO.File]::GetAttributes($Target)
    if (($attr -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { exit 1 }
    if ((($attr -band [System.IO.FileAttributes]::Directory) -ne 0) -ne ($Kind -eq 'directory')) { exit 1 }
    if ($Kind -eq 'directory') { $acl = [System.IO.Directory]::GetAccessControl($Target) }
    else { $acl = [System.IO.File]::GetAccessControl($Target) }
    # Report every ACE, including inherited rules. A null DACL grants everyone access.
    $raw = [System.Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
    if ($null -eq $raw.DiscretionaryAcl) { exit 1 }
    $rules = @(foreach ($ace in $raw.DiscretionaryAcl) {
        @{ type = $ace.AceType.ToString(); sid = $ace.SecurityIdentifier.Value }
    })
    $proof = @{ current = $me.Value; owner = $raw.Owner.Value; rules = $rules }
    [Console]::WriteLine((ConvertTo-Json -InputObject $proof -Depth 4 -Compress))
    exit 0
} catch {
    exit 1
}
