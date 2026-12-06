# Connect to the iDrive head unit through Polygon

Use **Polygon** to reach the car over its physical ENET cable. Use **Quadrilateral** to store and verify the backup. When operating from T3, the linked agent runs the Windows commands on Polygon. The head unit supplies files through its existing SSH login.

| Machine | Role | Shell |
| --- | --- | --- |
| Quadrilateral | Create the capture folder and verify the finished files | Linux shell |
| Polygon | Identify the car, verify its SSH host key, and stream files to the shared folder | PowerShell |
| iDrive head unit | Serve the app directories, logs, and stored packages | Existing SSH or SFTP session |

## 1. Prepare the destination on Quadrilateral

Create one private folder per backup. The UTC timestamp identifies the run on both machines. Keep the same folder name when resuming an interrupted run.

```sh
cd /home/solid/files/code/id7/id7-hollows-apps
umask 077
run="head-unit-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p out
mkdir "out/$run" && printf '%s\n' "$run"
df -h out
```

Use the printed folder name in step 2. Allow space for the archives, their inventories, and an incomplete batch. The capture belongs under `out/` in this repository.

## 2. Open the session on Polygon

1. Connect Polygon to the vehicle’s ENET cable. Keep its separate network connection to T3 and the Quadrilateral share available. Keep the laptop awake for the transfer.
2. In T3, select Polygon from **linked environments**. For an agent-operated backup, explicitly authorize the linked agent on Polygon to perform the read-only collection. The `t3_environment_links` result should show `polygon` as `reachable`.
3. In Polygon’s PowerShell session, run `hostname` and confirm it identifies the laptop. The T3 connection uses the linked environment and works independently of whether Quadrilateral can resolve `polygon` as an SSH hostname.
4. Set the paths and verify write access by recording the start time in the new folder. If the project is already mapped to a drive, its existing mapped path can be used for `$repo`.

```powershell
$repo = '\\quadrilateral\root\home\solid\files\code\id7\id7-hollows-apps'
$run = Read-Host 'Capture folder name printed by Quadrilateral'
$capture = Join-Path (Join-Path $repo 'out') $run
if (-not (Test-Path -LiteralPath $capture -PathType Container)) {
    throw 'Open the existing project share and confirm the capture folder name.'
}
Set-Content -LiteralPath (Join-Path $capture 'polygon-start-utc.txt') `
    -Value ([DateTime]::UtcNow.ToString('o')) -ErrorAction Stop
Get-Command ssh.exe, sftp.exe, tar.exe, py.exe
```

The examples use Windows OpenSSH, Windows `tar.exe`, and Python 3 via `py -3`. Keep the enrolled SSH private key at its existing location. Only its path is needed on Polygon.

## 3. Identify the head unit on the physical ENET adapter

First identify the Ethernet adapter attached to the car. Record its current alias and IPv4 address. Windows can assign a different alias when a USB Ethernet adapter is reconnected.

```powershell
Get-NetAdapter -Physical | Format-Table Name, InterfaceDescription, Status, LinkSpeed
Get-NetIPConfiguration | Format-Table InterfaceAlias, IPv4Address, IPv4DefaultGateway
$enetAlias = Read-Host 'Exact name of the Ethernet adapter connected to the car'
$enet = Get-NetAdapter -Name $enetAlias -ErrorAction Stop
if ($enet.Status -ne 'Up') { throw 'Connect the ENET adapter before continuing.' }
```

The **ENET gateway** identifies the vehicle and reports the **head-unit IPv4 address**. Use the reported head-unit address as the SSH destination. The following commands use the read-only discovery and IP lookup helpers in the existing sibling checkout. `-B` keeps Python from writing bytecode into that checkout.

```powershell
Push-Location -LiteralPath (Join-Path (Split-Path -Parent $repo) 'idrive7-8-ssh-root') -ErrorAction Stop
try {
    py -3 -B -c "from mgu7.discovery import discover; print('\n'.join(f'{g.ip}  VIN ending {g.vin[-6:]}' for g in discover()))"
    if ($LASTEXITCODE -ne 0) { throw 'Check the Python launcher and the sibling checkout.' }

    $gateway = Read-Host 'ENET gateway IPv4 for the intended vehicle'
    $route = @(Find-NetRoute -RemoteIPAddress $gateway -ErrorAction Stop)
    if ($route.InterfaceIndex -notcontains $enet.ifIndex) {
        throw 'Select the gateway reached through the car-connected Ethernet adapter.'
    }
    $readAddress = @'
import socket, sys
from mgu7.diag import read_mgu_ip
from mgu7.hsfz import EnetClient

socket.setdefaulttimeout(5)
client = EnetClient(sys.argv[1])
try:
    client.connect()
    print(read_mgu_ip(client)[0])
finally:
    client.close()
'@
    $unitIp = $readAddress | py -3 -B - $gateway
    if ($LASTEXITCODE -ne 0 -or -not $unitIp) { throw 'Repeat the ENET address lookup.' }
} finally {
    Pop-Location
}
```

When discovery returns several gateways, select the entry for the intended vehicle and check the interface. With an empty result, check the cable, adapter status, and whether iDrive is awake. An existing project ENET lookup can also supply `$unitIp`.

Use the SSH port from the vehicle’s enrollment. Port 22 is the usual setting. Confirm both the TCP result and the chosen interface. A successful TCP result establishes reachability. SSH verifies the server’s identity in the next step. [Windows TCP connection checks](https://learn.microsoft.com/en-us/powershell/module/nettcpip/test-netconnection)

```powershell
$sshPort = 22
$tcp = Test-NetConnection -ComputerName $unitIp -Port $sshPort -InformationLevel Detailed
$tcp | Select-Object RemoteAddress, RemotePort, InterfaceAlias, SourceAddress, TcpTestSucceeded
if (-not $tcp.TcpTestSucceeded -or $tcp.InterfaceAlias -ne $enet.Name) {
    throw 'Confirm the head-unit address, ENET route, and enrolled SSH port.'
}
```

## 4. Verify the host key on the open connection

The **host key** identifies the head unit. Polygon’s **login key** authenticates the user to it. The MGU can generate missing host keys under `/run/sshd` at startup, so a saved fingerprint can become stale. Verify the fingerprint displayed by the connection that will authenticate and read the files.

Start in the capture folder. Use an interactive terminal on Polygon so the operator can see and answer an SSH prompt. When using a linked agent, keep the terminal session ID until the prompt has been answered. The example selects the ED25519 host key and a SHA-256 fingerprint. Set `$login` to the enrolled SSH username if it differs. For an identity already loaded in Polygon’s SSH agent, leave the key-path prompt empty.

```powershell
Set-Location -LiteralPath $capture
$login = 'root'
$target = "$login@$unitIp"
$key = $env:MGU_KEY
if (-not $key) { $key = Read-Host 'Path to enrolled SSH key, or Enter to use ssh-agent' }
$sshOptions = @(
    '-o', "Port=$sshPort",
    '-o', 'BatchMode=no',
    '-o', 'PreferredAuthentications=publickey',
    '-o', 'HostKeyAlgorithms=ssh-ed25519',
    '-o', 'FingerprintHash=sha256',
    '-o', 'UpdateHostKeys=no',
    '-o', 'ConnectTimeout=15',
    '-o', 'ServerAliveInterval=10',
    '-o', 'ServerAliveCountMax=3'
)
if ($key) {
    $sshOptions += @('-i', (Resolve-Path -LiteralPath $key -ErrorAction Stop).Path,
                     '-o', 'IdentitiesOnly=yes')
}
$trust = @('-o', 'StrictHostKeyChecking=yes')
sftp.exe @sshOptions @trust $target
```

**Saved key matches.** At the `sftp>` prompt, continue directly to step 5. The keepalive settings also apply to later SSH commands that reuse `$sshOptions`.

**New or changed host key.** Recheck the gateway, vehicle, head-unit address, and physical adapter from step 3. Open the following session with a new capture-specific host-key file. Use a fresh numbered filename for each separately approved rotation. Run commands using this pin from the same capture directory.

```powershell
$pinName = 'capture-known-hosts-01'
if (Test-Path -LiteralPath $pinName) { throw 'Reuse the existing pin strictly, or select a new name for an approved rotation.' }
$pin = "UserKnownHostsFile=./$pinName"
$trust = @('-o', $pin, '-o', 'StrictHostKeyChecking=yes')
sftp.exe @sshOptions -o $pin -o StrictHostKeyChecking=ask $target
```

Leave that process at its fingerprint prompt. Compare the displayed fingerprint against a trusted record, or obtain the owner’s approval for that fingerprint on the confirmed physical link. Enter `yes` **in that same process** once approved, then continue at its `sftp>` prompt. OpenSSH records the public key in the capture folder. Subsequent commands use `$trust` to require a match. If the waiting connection expires, verify the fingerprint presented by the replacement connection. [OpenSSH host-key checking](https://man.openbsd.org/ssh_config#StrictHostKeyChecking)

## 5. Confirm identity and read the live app registry

At `sftp>`, confirm that the local destination is the capture directory and fetch the device identity file.

```text
lpwd
get /etc/machine-id machine-id.current
```

With this SFTP session open, compare `machine-id.current` against the machine-ID file from a trusted capture. On Quadrilateral, substitute the path to that reference and use the run name from step 1.

```sh
trusted_id='/path/to/trusted/capture/files/etc/machine-id'
cmp -- "$trusted_id" "out/$run/machine-id.current"
```

Exit status `0` means the files match. Investigate a mismatch before collecting app data. For a first backup, establish identity using the confirmed vehicle and approved host key, then retain the captured machine ID as a reference for the next run.

Use the same SFTP connection to copy the registry. Each row maps a numeric UID to an app ID. The corresponding storage directory is `/var/opt/public/oap/oap_<uid>`.

```text
get -p /var/opt/public/oap/oap_12201/security/uids.txt registry-start.txt
ls /var/opt/public/oap
bye
```

**SSH shell alternative.** If only shell access is available, use the same verified host-key options with `ssh.exe`. For a new pin, apply the interactive `ask` procedure to the first shell connection. Compare the reported machine-ID digest with `sha256sum "$trusted_id"` on Quadrilateral, then save the registry text on Polygon.

```powershell
ssh.exe -T @sshOptions @trust $target 'sha256sum /etc/machine-id'
if ($LASTEXITCODE -ne 0) { throw 'Check the SSH session and the device identity command.' }
```

After confirming the digest, run the registry read.

```powershell
$rows = ssh.exe -T @sshOptions @trust $target 'cat /var/opt/public/oap/oap_12201/security/uids.txt'
if ($LASTEXITCODE -ne 0) { throw 'Read the registry again before selecting app paths.' }
$rows | Set-Content -LiteralPath .\registry-start.txt -Encoding utf8 -ErrorAction Stop
```

## 6. Transfer the selected files

Collect current and rotating logs first. Then collect the app homes, installed packages, installer records, and stored crash reports within the requested scope. Use the live directory listing alongside the registry so system UID directories are included. Record the device clock and the start and end time for each batch. Follow a registry change with a fresh listing and copy any newly present app homes.

For a stored log directory that is a symbolic link, record the link and resolve its target with `readlink -f` on the head unit. Include the confirmed target in the batch when its files are in scope. By default, `tar` preserves the link itself.

For a small selection, use SFTP `get -p` on individual regular files. For a UID tree, stream `tar` over SSH with `-T` and compress the stream on Polygon. The example below looks up Live Data Viewer in the saved registry and writes one batch. Use other app IDs and source directories from the inventory for additional batches.

```powershell
$entry = @(Select-String -LiteralPath .\registry-start.txt -Pattern '^([0-9]+)=live_data_viewer$')
if ($entry.Count -ne 1) { throw 'Check the app ID against the current registry.' }
$appUid = $entry[0].Matches[0].Groups[1].Value
$bundle = "app-$appUid.tar.gz"
$partial = "$bundle.partial"
if (Test-Path -LiteralPath $bundle) { throw 'A completed batch already has this name.' }
$source = "var/opt/public/oap/oap_$appUid"

$writeArchive = @'
import gzip, shutil, subprocess, sys

with open(sys.argv[1], 'xb') as destination:
    with subprocess.Popen(sys.argv[2:], stdout=subprocess.PIPE) as connection:
        with connection.stdout, gzip.GzipFile(fileobj=destination, mode='wb', compresslevel=1) as archive:
            shutil.copyfileobj(connection.stdout, archive)
        sys.exit(connection.wait())
'@
py -3 -c $writeArchive $partial ssh.exe -T @sshOptions @trust $target "exec tar -cf - -C / $source"
if ($LASTEXITCODE -ne 0) { throw 'Keep the partial batch and check the SSH or tar diagnostic.' }

$members = tar.exe -tzf $partial
if ($LASTEXITCODE -ne 0) { throw 'Archive listing is incomplete. Keep the partial batch.' }
$members | Set-Content -LiteralPath "$bundle.members.txt" -Encoding utf8 -ErrorAction Stop
Move-Item -LiteralPath $partial -Destination $bundle -ErrorAction Stop
$hash = (Get-FileHash -LiteralPath $bundle -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::AppendAllText((Join-Path $capture 'SHA256SUMS'), "$hash  $bundle`n", [Text.Encoding]::ASCII)
```

The writer opens a new partial file exclusively, copies binary stdout, and leaves SSH and `tar` diagnostics on stderr. It works independently of the PowerShell version’s handling of binary redirection. Keep the member list with each archive and compare it with the selected source paths. For live databases, include any WAL and journal companions present at capture time. [PowerShell redirection behavior](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_redirection)

**Project downloader.** For a resumable file-by-file capture, `mgu download` starts its own noninteractive SSH process using Polygon’s configured host-key records. Use it when those records already match. A pin supplied only through `$trust` applies to the explicit OpenSSH commands above. The app-name command collects `data`, `kvs`, `share`, and `security`. Repeat the exact command with its original `--out` folder to resume. Keep `.mgu-download/` and `manifest.json` with the files. [Project downloader and options](../README.md#download-files)

```powershell
$mguOptions = @('--root', $repo, '--host', $target, '--port', "$sshPort")
if ($key) { $mguOptions += @('--key', $key) }
& (Join-Path $repo 'out\mgu.exe') @mguOptions download live_data_viewer --out (Join-Path $capture 'live-data-viewer-files')
```

## 7. Resume at the interrupted step

| Observation | Action |
| --- | --- |
| T3 shows Polygon offline | Restore Polygon’s T3 network connection and reopen the same linked session. Check the original transfer process and whether its partial file is still growing. Let an active writer finish. |
| The share is unavailable | Restore Polygon’s network path to the existing share. Recheck the exact dated folder and write access before starting another batch. |
| The SSH connection closes | Confirm the ENET adapter and current head-unit address, then reconnect with the same capture pin and `StrictHostKeyChecking=yes`. Recheck the device identity before continuing. |
| A reconnect presents a different fingerprint | Repeat physical endpoint verification. Use the owner’s trust decision for this run. If it covered only the earlier fingerprint, obtain approval for the new one on the open connection. Record a new pin for the new key. |
| SSH reports `Permission denied (publickey)` | Check the enrolled username, key path, and port. If using an SSH agent, use `ssh-add -l` on Polygon to check the loaded public-key fingerprints. |
| A writer has stopped with a `.partial` file | Preserve it under a distinct attempt name. Restart that archive batch from the beginning with a fresh partial file. Keep completed batches whose checksums verify. |
| A log changes or rotates during a batch | Keep the readable copy and its timestamp. Copy the current or rotated path into a later batch and record both observations. |

To check a transfer after T3 reconnects, inspect the processes on Polygon and the partial files in this run. Match the process ID or start time to the original terminal. A growing file confirms progress. An unchanged size on a single check is inconclusive while the compressor or network share buffers data.

```powershell
Get-Process -Name ssh, sftp, python -ErrorAction SilentlyContinue |
    Select-Object Id, ProcessName, StartTime
Get-ChildItem -LiteralPath $capture -Filter '*.partial' |
    Select-Object Name, Length, LastWriteTimeUtc
```

When resuming in a **new PowerShell terminal**, restore the variables from steps 2–4 using the existing run name. For a capture-specific pin, select the most recently approved file for this vehicle and reconnect strictly. An ordinary saved host key uses `$trust = @('-o', 'StrictHostKeyChecking=yes')`.

```powershell
Set-Location -LiteralPath $capture
$pinName = Read-Host 'Existing capture pin filename, for example capture-known-hosts-01'
if (-not (Test-Path -LiteralPath $pinName -PathType Leaf)) { throw 'Locate the approved pin in the capture folder.' }
$trust = @('-o', "UserKnownHostsFile=./$pinName", '-o', 'StrictHostKeyChecking=yes')
sftp.exe @sshOptions @trust $target
```

## 8. Verify on Quadrilateral and close the connection

After all writers have finished, run the following in the dated folder. `gzip -t` checks each compressed stream, `tar -tzf` reads its member list, and `sha256sum -c` compares the destination bytes with the checksums recorded by Polygon.

```sh
cd "/home/solid/files/code/id7/id7-hollows-apps/out/$run"
(
    set -e
    for archive in ./*.tar.gz; do
        gzip -t -- "$archive"
        tar -tzf "$archive" > /dev/null
    done
    sha256sum -c SHA256SUMS
)
```

Account for every intended batch in `SHA256SUMS` and every selected source path in the member inventories. Record any unreadable paths, special files, or files that changed during copying. When device reads are complete, close any remaining SFTP session with `bye` or SSH shell with `exit`. Polygon can disconnect from the vehicle once the final car-side transfer has finished and its session is closed. Further integrity checks run against the saved files on Quadrilateral.
