"""Small dependency-free reader for BIFF8 .xls files (OLE compound stream)."""
from __future__ import annotations

import json
import math
import struct
import re
from pathlib import Path

OLE_MAGIC = bytes.fromhex("D0CF11E0A1B11AE1")
FREE = 0xFFFFFFFF
END = 0xFFFFFFFE
FAT_SECTOR = 0xFFFFFFFD
DIFAT_SECTOR = 0xFFFFFFFC


def _compound_stream(path: Path, stream_name: str) -> bytes:
    data = path.read_bytes()
    if data[:8] != OLE_MAGIC:
        raise ValueError("Not an OLE .xls file")
    sector_size = 1 << struct.unpack_from("<H", data, 30)[0]
    mini_size = 1 << struct.unpack_from("<H", data, 32)[0]
    mini_cutoff = struct.unpack_from("<I", data, 56)[0]

    def sector(i: int) -> bytes:
        start = 512 + i * sector_size
        return data[start:start + sector_size]

    fat_sector_ids = [x for x in struct.unpack_from("<109I", data, 76) if x < DIFAT_SECTOR]
    difat_id = struct.unpack_from("<I", data, 68)[0]
    difat_count = struct.unpack_from("<I", data, 72)[0]
    for _ in range(difat_count):
        chunk = sector(difat_id)
        words = struct.unpack("<%dI" % (len(chunk) // 4), chunk)
        fat_sector_ids.extend(x for x in words[:-1] if x < DIFAT_SECTOR)
        difat_id = words[-1]
    fat = []
    for sid in fat_sector_ids:
        fat.extend(struct.unpack("<%dI" % (sector_size // 4), sector(sid)))

    def read_chain(start: int, table: list[int], get_sector) -> bytes:
        blocks, seen, sid = [], set(), start
        while sid < DIFAT_SECTOR and sid not in seen and sid < len(table):
            seen.add(sid)
            blocks.append(get_sector(sid))
            sid = table[sid]
        return b"".join(blocks)

    directory_sid = struct.unpack_from("<I", data, 48)[0]
    directory = read_chain(directory_sid, fat, sector)
    entries = []
    for i in range(0, len(directory), 128):
        entry = directory[i:i + 128]
        if len(entry) < 128:
            continue
        name_len = struct.unpack_from("<H", entry, 64)[0]
        name = entry[:max(0, name_len - 2)].decode("utf-16le", "replace") if name_len >= 2 else ""
        kind = entry[66]
        first = struct.unpack_from("<I", entry, 116)[0]
        size = struct.unpack_from("<Q", entry, 120)[0]
        entries.append((name, kind, first, size))
    target = next((x for x in entries if x[0] == stream_name and x[1] == 2), None)
    if target is None:
        raise ValueError(f"OLE stream {stream_name!r} is missing")
    _, _, first, size = target
    if size >= mini_cutoff:
        return read_chain(first, fat, sector)[:size]

    root = next(x for x in entries if x[1] == 5)
    mini_stream = read_chain(root[2], fat, sector)[:root[3]]
    mini_fat_sid = struct.unpack_from("<I", data, 60)[0]
    mini_fat_count = struct.unpack_from("<I", data, 64)[0]
    mini_fat_bytes = read_chain(mini_fat_sid, fat, sector)[:mini_fat_count * sector_size]
    mini_fat = list(struct.unpack("<%dI" % (len(mini_fat_bytes) // 4), mini_fat_bytes))

    def mini_sector(i: int) -> bytes:
        return mini_stream[i * mini_size:(i + 1) * mini_size]

    return read_chain(first, mini_fat, mini_sector)[:size]


class _SSTCursor:
    def __init__(self, parts: list[bytes]):
        self.parts, self.part, self.pos = parts, 0, 0

    def _advance(self) -> bool:
        if self.part + 1 >= len(self.parts):
            return False
        self.part += 1
        self.pos = 0
        return True

    def read(self, n: int) -> bytes:
        out = bytearray()
        while n:
            if self.pos >= len(self.parts[self.part]) and not self._advance():
                raise ValueError("Truncated shared string table")
            take = min(n, len(self.parts[self.part]) - self.pos)
            out.extend(self.parts[self.part][self.pos:self.pos + take])
            self.pos += take
            n -= take
        return bytes(out)

    def read_chars(self, count: int, wide: bool) -> str:
        chars: list[str] = []
        while count:
            if self.pos >= len(self.parts[self.part]):
                if not self._advance():
                    raise ValueError("Truncated shared string characters")
                wide = bool(self.read(1)[0] & 1)
            width = 2 if wide else 1
            available = len(self.parts[self.part]) - self.pos
            take_chars = min(count, available // width)
            if take_chars == 0:
                # A UTF-16 character must not be split across BIFF CONTINUE records.
                raise ValueError("Unexpected split UTF-16 character")
            raw = self.read(take_chars * width)
            chars.append(raw.decode("utf-16le" if wide else "latin1", "replace"))
            count -= take_chars
        return "".join(chars)


def _biff_records(stream: bytes):
    pos = 0
    while pos + 4 <= len(stream):
        rid, size = struct.unpack_from("<HH", stream, pos)
        end = pos + 4 + size
        if end > len(stream):
            raise ValueError(f"Invalid BIFF record length at offset {pos}")
        yield pos, rid, stream[pos + 4:end]
        pos = end


def _shared_strings(records: list[tuple[int, int, bytes]]) -> list[str]:
    for i, (_, rid, payload) in enumerate(records):
        if rid != 0x00FC:
            continue
        parts = [payload]
        j = i + 1
        while j < len(records) and records[j][1] == 0x003C:
            parts.append(records[j][2])
            j += 1
        cur = _SSTCursor(parts)
        total, unique = struct.unpack("<II", cur.read(8))
        strings = []
        for _ in range(unique):
            cch = struct.unpack("<H", cur.read(2))[0]
            flags = cur.read(1)[0]
            rich_runs = struct.unpack("<H", cur.read(2))[0] if flags & 0x08 else 0
            ext_len = struct.unpack("<I", cur.read(4))[0] if flags & 0x04 else 0
            text = cur.read_chars(cch, bool(flags & 1))
            if rich_runs:
                cur.read(rich_runs * 4)
            if ext_len:
                cur.read(ext_len)
            strings.append(text)
        if total < unique:
            raise ValueError("Invalid SST string counts")
        return strings
    return []


def _xl_string(raw: bytes, offset: int) -> tuple[str, int]:
    cch = struct.unpack_from("<H", raw, offset)[0]
    offset += 2
    flags = raw[offset]
    offset += 1
    if flags & 0x08:
        offset += 2
    ext_len = struct.unpack_from("<I", raw, offset)[0] if flags & 0x04 else 0
    if flags & 0x04:
        offset += 4
    width = 2 if flags & 1 else 1
    text = raw[offset:offset + cch * width].decode("utf-16le" if width == 2 else "latin1", "replace")
    offset += cch * width + ext_len
    return text, offset


def _rk(raw: int) -> float:
    if raw & 2:
        value = raw >> 2
        if value & (1 << 29):
            value -= 1 << 30
        number = float(value)
    else:
        bits = (raw & 0xFFFFFFFC) << 32
        number = struct.unpack("<d", struct.pack("<Q", bits))[0]
    return number / 100 if raw & 1 else number


def read_xls(path: Path) -> dict:
    stream = _compound_stream(path, "Workbook")
    records = list(_biff_records(stream))
    strings = _shared_strings(records)
    sheets = []
    bounds = []
    for _, rid, payload in records:
        if rid != 0x0085 or len(payload) < 8:
            continue
        offset = struct.unpack_from("<I", payload, 0)[0]
        cch, flags = payload[6], payload[7]
        width = 2 if flags & 1 else 1
        name = payload[8:8 + cch * width].decode("utf-16le" if width == 2 else "latin1", "replace")
        bounds.append((offset, name))

    def put(cells: dict, row: int, col: int, value):
        if isinstance(value, float) and not math.isfinite(value):
            return
        cells.setdefault(row, {})[col] = value

    for sheet_index, (start, name) in enumerate(bounds):
        end = bounds[sheet_index + 1][0] if sheet_index + 1 < len(bounds) else len(stream)
        cells: dict[int, dict[int, object]] = {}
        sub = list(_biff_records(stream[start:end]))
        for _, rid, p in sub:
            if rid == 0x00FD and len(p) >= 10:  # LABELSST
                row, col, _xf, si = struct.unpack_from("<HHHI", p, 0)
                put(cells, row, col, strings[si] if si < len(strings) else "")
            elif rid == 0x0203 and len(p) >= 14:  # NUMBER
                row, col, _xf = struct.unpack_from("<HHH", p, 0)
                put(cells, row, col, struct.unpack_from("<d", p, 6)[0])
            elif rid == 0x027E and len(p) >= 10:  # RK
                row, col, _xf, value = struct.unpack_from("<HHHI", p, 0)
                put(cells, row, col, _rk(value))
            elif rid == 0x00BD and len(p) >= 10:  # MULRK
                row, first_col = struct.unpack_from("<HH", p, 0)
                last_col = struct.unpack_from("<H", p, len(p) - 2)[0]
                pos = 4
                for col in range(first_col, last_col + 1):
                    _xf = struct.unpack_from("<H", p, pos)[0]
                    value = struct.unpack_from("<I", p, pos + 2)[0]
                    put(cells, row, col, _rk(value))
                    pos += 6
            elif rid == 0x0204 and len(p) >= 8:  # LABEL
                row, col = struct.unpack_from("<HH", p, 0)
                text, _ = _xl_string(p, 6)
                put(cells, row, col, text)
        matrix = []
        if cells:
            max_row = max(cells)
            max_col = max(max(r) for r in cells.values())
            for r in range(max_row + 1):
                matrix.append([cells.get(r, {}).get(c, "") for c in range(max_col + 1)])
        sheets.append({"name": name, "rows": matrix, "nonemptyRows": sum(bool(r) for r in cells.values())})
    return {"sheets": sheets, "sharedStringCount": len(strings), "biffRecordCount": len(records),
            "streamBytes": len(stream), "oleSectorSize": 1 << struct.unpack_from("<H", path.read_bytes(), 30)[0]}


def parse_postal_prefixes(path: Path, counties: list[str]) -> dict:
    """Read the source's six side-by-side table streams in reading order."""
    book = read_xls(path)
    if not book["sheets"] or not book["sheets"][0]["rows"]:
        raise ValueError("Postal-code workbook contains no populated first sheet")
    rows = book["sheets"][0]["rows"]
    headers = set(counties) | {"南海諸島"}
    current_county = ""
    prefixes, unresolved = [], []
    # The worksheet has six independent name/code pairs across each row.
    # Column bands continue the same geographic section into the next band.
    for base in range(0, 16, 3):
        for row_index, row in enumerate(rows):
            raw_name = row[base] if base < len(row) else ""
            raw_code = row[base + 1] if base + 1 < len(row) else ""
            name = str(raw_name).strip() if raw_name is not None else ""
            if not name and raw_code in (None, ""):
                continue
            if row_index == 0 and "郵遞區號前3碼一覽表" in name:
                continue
            if name in headers and raw_code in (None, ""):
                current_county = name
                continue
            is_county_code = name in counties and isinstance(raw_code, (int, float))
            if is_county_code:
                current_county = name
            if not name or raw_code in (None, ""):
                unresolved.append({"sheet": book["sheets"][0]["name"], "row": row_index + 1,
                                   "column": base + 1, "name": name,
                                   "reason": "Nonempty row has no code or recognized county heading"})
                continue
            if isinstance(raw_code, (int, float)) and float(raw_code).is_integer():
                code = f"{int(raw_code):03d}"
            else:
                code = re.sub(r"\s", "", str(raw_code))
            if not re.fullmatch(r"\d{3}", code):
                unresolved.append({"sheet": book["sheets"][0]["name"], "row": row_index + 1,
                                   "column": base + 2, "name": name,
                                   "rawCode": str(raw_code), "reason": "Postal prefix is not exactly three digits"})
                continue
            if not current_county:
                unresolved.append({"sheet": book["sheets"][0]["name"], "row": row_index + 1,
                                   "column": base + 1, "name": name, "postalCode": code,
                                   "reason": "No recognized parent county in worksheet reading order"})
                continue
            prefixes.append({"postalCode": code, "county": current_county,
                             "areaName": re.sub(r"\s+", "", name), "rawAreaName": name,
                             "sourceSheet": book["sheets"][0]["name"],
                             "sourceRow": row_index + 1, "sourceColumn": base + 1})
    code_counts: dict[str, int] = {}
    for item in prefixes:
        code_counts[item["postalCode"]] = code_counts.get(item["postalCode"], 0) + 1
    duplicates = {k: v for k, v in code_counts.items() if v > 1}
    return {"workbook": book, "records": prefixes, "unresolved": unresolved,
            "duplicatePostalCodes": duplicates}
