"""Detect the Xtensa stack realignment sequence seen in the inbox crash."""

import argparse
import re
import subprocess
import sys
from pathlib import Path

DEFAULT_ELF = (Path(__file__).resolve().parents[1] / "firmware" / "target"
               / "xtensa-esp32s3-espidf" / "release" / "rauna-firmware")


def unsafe_frames(lines):
    # Limit the search to the prologue. In the body, literal pools can
    # disassemble as an apparent write to a1 even when they are data.
    function = ""
    remaining = 0
    for line in lines:
        if line.rstrip().endswith(">:"):
            function = line.strip()
            remaining = 0
        elif re.search(r"\bentry\s+a1,", line):
            remaining = 8
        elif re.search(r"\bretw(?:\.n)?\b", line):
            # A short function ends here. What follows may be its literals.
            remaining = 0
        elif remaining:
            remaining -= 1
            if re.search(r"\badd(?:\.n)?\s+a1,\s*a1,\s*a\d+\b", line):
                yield function, line.strip()
                remaining = 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("elf", nargs="?", type=Path, default=DEFAULT_ELF)
    parser.add_argument("--objdump", default="xtensa-esp32s3-elf-objdump")
    args = parser.parse_args()
    dump = subprocess.check_output([args.objdump, "-dC", str(args.elf)], text=True)
    if not re.search(r"\bentry\s+a1,", dump):
        sys.exit("No Xtensa windowed functions found")
    matches = list(unsafe_frames(dump.splitlines()))
    for function, instruction in matches:
        print(function, instruction, sep="\n")
    if matches:
        sys.exit(f"Review {len(matches)} stack pointer adjustment(s) after entry")
    print("No matching Xtensa stack realignment found")


if __name__ == "__main__":
    main()
