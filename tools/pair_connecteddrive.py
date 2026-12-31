"""Pair the private report uploader over an existing verified MGU SSH connection."""
import argparse
import getpass
import ipaddress
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys
import urllib.request

REPO = "alexp50/bmw-connecteddrive-logs"
REMOTE = r"""
const fs=require('fs');
const home='/var/opt/mgu-cluster-light-keeper';
const base=fs.lstatSync(home);
if (!base.isDirectory() || base.uid!==0 || (base.mode&0o022) || fs.realpathSync(home)!==home)
    throw Error('Unexpected helper directory');
const dest=home+'/upload.token';
const action=process.argv[1];
function inspect(name) {
    try { return fs.lstatSync(name); }
    catch (e) { if (e.code!=='ENOENT') throw e; return null; }
}
function phoneToken(uid) {
    if (!Number.isInteger(uid) || uid<12203 || uid>12450) throw Error('Unexpected app UID');
    const dir=home+'/phone-'+uid, owner=inspect(dir);
    if (!owner) return null;
    if (!owner.isDirectory() || owner.uid!==uid || (owner.mode&0o7777)!==0o700 ||
        fs.realpathSync(dir)!==dir) throw Error('Unexpected phone directory');
    const file=dir+'/upload.token', st=inspect(file);
    if (!st) return null;
    if (!st.isFile() || st.uid!==uid || (st.mode&0o7777)!==0o600 || st.nlink!==1)
        throw Error('Unexpected phone credential');
    return file;
}
if (action==='remove') {
    // Include previous app slots after reinstall, even if THE 7 is no longer installed.
    const tokens=fs.readdirSync(home).filter(name=>/^phone-1[0-9]{4}$/.test(name))
        .map(name=>phoneToken(Number(name.slice(6)))).filter(Boolean);
    if (inspect(dest)) fs.unlinkSync(dest);
    // unlink removes only the directory entry, never a link target.
    for (const file of tokens) fs.unlinkSync(file);
    process.exit(0);
}
const keeper=require(home+'/current/keeper.js');
const pkg=keeper.keeperPackage(keeper.locations('/var/opt'));
if (!pkg || !['0.7.1','0.7.2','0.7.3','0.8.0','0.8.1','0.8.2','0.8.3','0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22','0.8.23','0.9.0','0.9.1','0.9.2','0.9.3'].includes(pkg.version) || !fs.existsSync(home+'/current/send-reports.js'))
    throw Error('Update both THE 7 packages first');
if (action==='check') {
    phoneToken(pkg.uid);
    process.exit(0);
}
if (action!=='install') process.exit(1);
const key=fs.readFileSync(0,'utf8').trim();
if (!/^github_pat_[A-Za-z0-9_]{40,220}$/.test(key)) throw Error('Invalid credential format');
const tmp=dest+'.'+process.pid;
const fd=fs.openSync(tmp,'wx',0o600);
try {
    fs.writeFileSync(fd,key);
    fs.fchmodSync(fd,0o600);
    fs.fchownSync(fd,pkg.uid,0);
    fs.fsyncSync(fd);
    const phone=phoneToken(pkg.uid);
    fs.renameSync(tmp,dest);
    // Do not discard a working phone credential if the replacement failed.
    if (phone) fs.unlinkSync(phone);
} finally {
    fs.closeSync(fd);
    if(inspect(tmp)) fs.unlinkSync(tmp);
}
"""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("address", type=ipaddress.IPv4Address)
    parser.add_argument("--identity", required=True, type=Path)
    parser.add_argument("--known-hosts", required=True, type=Path)
    parser.add_argument("--remove", action="store_true")
    args = parser.parse_args()
    if not args.address.is_private or args.address.is_loopback:
        sys.exit("Use the local MGU address.")
    hosts = args.known_hosts.resolve(strict=True).as_posix()
    ssh = ["ssh", "-T", "-i", str(args.identity.resolve(strict=True)), "-o", "BatchMode=yes",
           "-o", "IdentitiesOnly=yes", "-o", "ConnectTimeout=6", "-o", "StrictHostKeyChecking=yes",
           "-o", 'UserKnownHostsFile="' + hosts + '"', "-o", "GlobalKnownHostsFile=none",
           "root@" + str(args.address)]

    def run(action, secret=b""):
        cmd = "/usr/bin/node -e " + shlex.quote(REMOTE) + " " + action
        subprocess.run(ssh + [cmd], input=secret, timeout=20, check=True)

    if args.remove:
        run("remove")
        print("Removed from iDrive. Revoke the token on GitHub as well.")
        return
    run("check")
    if not sys.stdin.isatty():
        sys.exit("Run in an interactive terminal.")
    token = getpass.getpass("Fine-grained GitHub token (hidden): ").strip()
    if not re.fullmatch(r"github_pat_[A-Za-z0-9_]{40,220}", token):
        sys.exit("Expected a fine-grained GitHub token.")
    req = urllib.request.Request("https://api.github.com/repos/" + REPO,
                                 headers={"Authorization": "Bearer " + token})
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=12) as res:
            meta = json.load(res)
    except OSError:
        sys.exit("Cannot confirm private repository access.")
    if not (meta["private"] and meta["id"] == 1508482005 and meta["full_name"] == REPO and meta["has_issues"]):
        sys.exit("Unexpected repository. Nothing installed.")
    run("install", token.encode("ascii"))
    print("Paired. In THE 7, select Diagnostic reports → Upload now to verify the first private report. Optionally turn on Automatic reports.")


if __name__ == "__main__":
    main()
