"""Versioned, fixed order. No paths or SQL are accepted from the SSH client."""
CORE = ("feedback-before.tar.gz", "zook_online.dump", "feedback-after.tar.gz")
PARTS = (CORE[0], CORE[1], "qudaka_online.dump", "zanalytics.dump", "zook_dev.dump",
         "qudaka_dev.dump", CORE[2], "roles.sql", "runtime.tar.gz")
MAGIC = b"ZOOK1\n"
BLOCK = 65536
