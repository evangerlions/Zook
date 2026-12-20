"""Add only the backup probe to the installed Monitor, preserving local transports."""
from pathlib import Path
import json
import os
import shutil
import subprocess
import tempfile
import time
import urllib.request

home = Path.home() / ".zook/ops-monitor"
app = home / "app/zook-monitor"
job = "gui/%s/net.youwoai.zook-monitor" % os.getuid()
agent = Path.home() / "Library/LaunchAgents/net.youwoai.zook-monitor.plist"
node = subprocess.check_output(["plutil", "-extract", "ProgramArguments.0", "raw", agent],
                               text=True).strip()
probe = Path("backup-probe.mjs")
changes = {}
for filename, edits in {
    "main.mjs": [("new Monitor({ origin, cli, incidents, policy, log });",
                  'new Monitor({ origin, cli, incidents, policy, log, backupPath: config.backup === true ? join(homedir(), ".zook", "backup", "status.json") : null });')],
    "monitor.mjs": [
        ('import { sampleFast', 'import { backupProbe } from "./backup-probe.mjs";\nimport { sampleFast'),
        ('  service: [', '  backup: ["backup"],\n  service: ['),
        ('constructor({ origin,', 'constructor({ backupPath, origin,'),
        ('Object.assign(this, { origin,', 'Object.assign(this, { backupPath, origin,'),
        ('    this.signals = signals;', '''    if (this.backupPath) {
      const backup = await backupProbe(this.backupPath, now);
      this.recordSamples({ backup }, now);
      signals.backup = backup.status;
    }
    this.signals = signals;''')],
    "incidents.mjs": [('new Set(["service", "sql"', 'new Set(["backup", "service", "sql"'),
                      ('incident.severity === "critical" ?', 'incident.severity === "critical" || incident.signal === "backup" ?')]
}.items():
    path = app / filename
    text = path.read_text()
    marker = {"main.mjs": "backupPath:", "monitor.mjs": "await backupProbe(",
              "incidents.mjs": 'incident.signal === "backup"'}[filename]
    if marker in text:
        continue
    for old, new in edits:
        if text.count(old) != 1:
            raise SystemExit("Unrecognized monitor version: " + filename)
        text = text.replace(old, new)
    changes[path] = text
changes[app / probe] = probe.read_text()
config = home / "config.json"
data = json.loads(config.read_text())
if data.get("backup") is not True:
    changes[config] = json.dumps(dict(data, backup=True), indent=2) + "\n"
changes = {p:s for p,s in changes.items() if not p.exists() or p.read_text()!=s}
if not changes:
    raise SystemExit(0)
os.umask(0o077)
saved = Path(tempfile.mkdtemp(dir=home, prefix="pre-backup-probe-"))
for path, text in changes.items():
    if path.exists():
        shutil.copy2(path, saved / path.name)
    staged = saved / ("next-" + path.name)
    staged.write_text(text)
    if path.suffix == ".mjs":
        subprocess.run([node, "--check", staged], check=True)
print("Saved", saved)
def restart():
    subprocess.run(["launchctl","kickstart","-k",job],check=True)
try:
    for path in changes:
        os.replace(saved / ("next-" + path.name), path)
    restart()
    for _ in range(30):
        time.sleep(2)
        try:
            with urllib.request.urlopen("http://127.0.0.1:%s/monitor/status" % data.get('port',18747),timeout=3) as r:
                signals=json.load(r)["signals"]
            if signals.get("backup") == "ok":
                print("backup probe OK")
                break
        except (OSError,KeyError):
            pass
    else:
        raise RuntimeError("probe unavailable")
except BaseException:
    for path in changes:
        if (saved / path.name).exists():
            shutil.copy2(saved / path.name, path)
        else:
            path.unlink(missing_ok=True)
    restart()
    raise
