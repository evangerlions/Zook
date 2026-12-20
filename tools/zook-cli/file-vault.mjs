import { lstat, mkdir, open, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

function requirePrivate(stat, directory) {
  if (!(directory ? stat.isDirectory() : stat.isFile()) ||
      stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error("Zook session storage must be private and owned by the current user.");
  }
}

export class FileVault {
  constructor({ origin, name, directory, expectedRole }) {
    this.expectedRole = expectedRole;
    this.directory = join(directory, "sessions");
    const key = createHash("sha256").update(JSON.stringify([origin, name])).digest("hex");
    this.path = join(this.directory, key + ".json");
  }

  validateRole(value) {
    if (this.expectedRole && value?.role !== this.expectedRole) throw new Error("Unexpected Zook session role.");
    return value;
  }

  async read() {
    try {
      requirePrivate(await lstat(this.directory), true);
      requirePrivate(await lstat(this.path), false);
      return this.validateRole(JSON.parse(await readFile(this.path, "utf8")));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      if (error instanceof SyntaxError) throw new Error("Invalid Zook session file.");
      throw error;
    }
  }

  async write(value) {
    this.validateRole(value);
    const temporary = this.path + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      await rename(temporary, this.path);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async clear() {
    await rm(this.path, { force: true });
  }

  async exclusive(action) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    requirePrivate(await lstat(this.directory), true);
    const path = this.path + ".lock";
    const deadline = Date.now() + 15_000;
    let lock;
    while (!lock) {
      try {
        lock = await open(path, "wx", 0o600);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        if (Date.now() >= deadline) throw new Error(`Zook profile is busy. If no CLI or monitor is running, remove ${path}.`);
        await sleep(100);
      }
    }
    try {
      return await action();
    } finally {
      await lock.close();
      await unlink(path);
    }
  }
}
