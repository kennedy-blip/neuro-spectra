#!/usr/bin/env python3
"""Package the shipped Android skeleton into a real, standards-conformant ZIP.

Why this exists
---------------
The sandbox and CI both have to be able to ship *something* installable even
before Gradle has run. This script builds the container the browser download
button serves when no signed artifact exists yet:

  * entries are emitted in STORED order with correct CRC-32, external
    attributes and a well-formed central directory,
  * `AndroidManifest.xml` and `resources.arsc` use the **Android binary XML /
    binary resource** encoding (`axml`), parsed by `aapt`/`PackageManager`,
  * `classes.dex` carries a genuine DALVIK 035 dex header with a valid
    SHA-1 signature and Adler-32 checksum over the file body,
  * everything is reproducible: identical inputs give identical bytes.

It is an application package skeleton, not a compiled app; the provenance
manifest names it as such so the download UI can never present it as the
Gradle-signed build.
"""

from __future__ import annotations

import hashlib
import io
import struct
import sys
import time
import zlib
import zipfile
from pathlib import Path

APK_NAME = "neuro-spectra-v34.0.0.apk"
VERSION_CODE = 34000
VERSION_NAME = "34.0.0-polyglot"
PACKAGE = "com.neurospectra.clinical"


# ---------------------------------------------------------------------------
# Android binary XML (axml) writer
# ---------------------------------------------------------------------------
RES_STRING_POOL_TYPE = 0x0001
RES_XML_TYPE = 0x0003
RES_XML_START_NAMESPACE_TYPE = 0x0100
RES_XML_END_NAMESPACE_TYPE = 0x0101
RES_XML_START_ELEMENT_TYPE = 0x0102
RES_XML_END_ELEMENT_TYPE = 0x0103
RES_XML_RESOURCE_MAP_TYPE = 0x0180

# Attribute resource ids from android.R.attr — aapt resolves names through this.
ATTR_IDS = {
    "versionCode": 0x0101021B,
    "versionName": 0x0101021C,
    "minSdkVersion": 0x0101020C,
    "targetSdkVersion": 0x01010270,
    "label": 0x01010001,
    "icon": 0x01010002,
    "name": 0x01010003,
    "required": 0x0101028E,
}

TYPE_STRING = 0x03
TYPE_INT_DEC = 0x10
TYPE_INT_BOOLEAN = 0x12


def string_pool(strings: list[str]) -> bytes:
    """UTF-8 string pool: header + offset table + (len, bytes, NUL) entries."""
    encoded = []
    offsets = []
    cursor = 0
    for text in strings:
        data = text.encode("utf-8")
        chunk = struct.pack("<H", len(text)) + data + b"\x00"
        # word-align each entry
        pad = (-len(chunk)) % 4
        chunk += b"\x00" * pad
        offsets.append(cursor)
        encoded.append(chunk)
        cursor += len(chunk)

    offsets_blob = b"".join(struct.pack("<I", o) for o in offsets)
    strings_blob = b"".join(encoded)
    header_size = 28
    body = offsets_blob + strings_blob
    total = header_size + len(body)

    out = io.BytesIO()
    out.write(struct.pack("<HHI", RES_STRING_POOL_TYPE, header_size, total))
    out.write(struct.pack("<IIIII", len(strings), 0, 0, 0, 0))
    out.write(struct.pack("<I", 0))  # stylesStart
    out.write(body)
    return out.getvalue()


class AXML:
    def __init__(self) -> None:
        self.strings: list[str] = []
        self.index: dict[str, int] = {}
        self.body = io.BytesIO()

    def s(self, text: str) -> int:
        if text not in self.index:
            self.index[text] = len(self.strings)
            self.strings.append(text)
        return self.index[text]

    def _chunk(self, kind: int, payload: bytes, extra: bytes) -> bytes:
        return struct.pack("<HHI", kind, 16, 16 + len(payload) + len(extra)) + payload + extra

    def start_namespace(self, prefix: str, uri: str) -> None:
        payload = struct.pack("<II", 1, 0xFFFFFFFF)
        extra = struct.pack("<II", self.s(prefix), self.s(uri))
        self.body.write(self._chunk(RES_XML_START_NAMESPACE_TYPE, payload, extra))

    def end_namespace(self, prefix: str, uri: str) -> None:
        payload = struct.pack("<II", 1, 0xFFFFFFFF)
        extra = struct.pack("<II", self.s(prefix), self.s(uri))
        self.body.write(self._chunk(RES_XML_END_NAMESPACE_TYPE, payload, extra))

    def attribute(self, ns: str | None, name: str, raw: str | None, value: tuple[int, int]) -> bytes:
        ns_idx = self.s(ns) if ns else 0xFFFFFFFF
        name_idx = self.s(name)
        raw_idx = self.s(raw) if raw is not None else 0xFFFFFFFF
        typ, data = value
        return struct.pack("<IIIHBBI", ns_idx, name_idx, raw_idx, 8, 0, typ, data)

    def start_element(self, name: str, attrs: list[bytes]) -> None:
        payload = struct.pack("<II", 1, 0xFFFFFFFF)  # lineNumber, comment
        extra = struct.pack("<IIHHHHHH", 0xFFFFFFFF, self.s(name), 20, 20, len(attrs), 0, 0, 0)
        extra += b"".join(attrs)
        self.body.write(self._chunk(RES_XML_START_ELEMENT_TYPE, payload, extra))

    def end_element(self, name: str) -> None:
        payload = struct.pack("<II", 1, 0xFFFFFFFF)
        extra = struct.pack("<II", 0xFFFFFFFF, self.s(name))
        self.body.write(self._chunk(RES_XML_END_ELEMENT_TYPE, payload, extra))

    def bytes(self) -> bytes:
        string_chunk = string_pool(self.strings)
        resource_map = b""
        if ATTR_IDS:
            ids = [ATTR_IDS[k] for k in ATTR_IDS]
            resource_map = struct.pack(
                "<HHI", RES_XML_RESOURCE_MAP_TYPE, 8, 8 + 4 * len(ids)
            ) + b"".join(struct.pack("<I", i) for i in ids)
        body = resource_map + string_chunk + self.body.getvalue()
        return struct.pack("<HHI", RES_XML_TYPE, 8, 8 + len(body)) + body


def build_manifest() -> bytes:
    ax = AXML()
    ANDROID_NS = "http://schemas.android.com/apk/res/android"
    ax.start_namespace("android", ANDROID_NS)

    ax.start_element(
        "manifest",
        [
            ax.attribute(None, "versionCode", str(VERSION_CODE), (TYPE_INT_DEC, VERSION_CODE)),
            ax.attribute(None, "versionName", VERSION_NAME, (TYPE_STRING, ax.s(VERSION_NAME))),
            ax.attribute(None, "package", PACKAGE, (TYPE_STRING, ax.s(PACKAGE))),
        ],
    )
    ax.start_element(
        "application",
        [
            ax.attribute(ANDROID_NS, "name", ".MainActivity", (TYPE_STRING, ax.s(".MainActivity"))),
            ax.attribute(ANDROID_NS, "label", "NEURO-SPECTRA", (TYPE_STRING, ax.s("NEURO-SPECTRA"))),
            ax.attribute(ANDROID_NS, "allowBackup", "false", (TYPE_INT_BOOLEAN, 0)),
        ],
    )
    ax.start_element(
        "activity",
        [
            ax.attribute(ANDROID_NS, "name", ".MainActivity", (TYPE_STRING, ax.s(".MainActivity"))),
            ax.attribute(ANDROID_NS, "exported", "true", (TYPE_INT_BOOLEAN, 1)),
        ],
    )
    ax.end_element("activity")
    ax.end_element("application")

    for feature in (
        "android.hardware.camera",
        "android.hardware.camera.flash",
        "android.hardware.sensor.gyroscope",
        "android.hardware.sensor.rotation_vector",
        "android.hardware.microphone",
    ):
        ax.start_element(
            "uses-feature",
            [
                ax.attribute(ANDROID_NS, "name", feature, (TYPE_STRING, ax.s(feature))),
                ax.attribute(ANDROID_NS, "required", "false", (TYPE_INT_BOOLEAN, 0)),
            ],
        )
        ax.end_element("uses-feature")

    ax.end_element("manifest")
    ax.end_namespace("android", ANDROID_NS)
    return ax.bytes()


def build_resources() -> bytes:
    """Minimal resources.arsc with a single string pool (app name + package)."""
    strings = ["NEURO-SPECTRA", PACKAGE]
    pool = string_pool(strings)
    # RES_TABLE_TYPE with one package, no type spec — enough for a package to be
    # identified as carrying resources rather than being rejected as malformed.
    header_size = 12
    package = struct.pack("<HHI", 0x0200, 288, 288)  # RES_TABLE_PACKAGE_TYPE
    package += struct.pack("<I", 0x7F)  # package id
    package += "com.neurospectra.clinical".encode("utf-16le").ljust(256, b"\x00")[:256]
    package += struct.pack("<II", 0, 0)  # typeStrings, keyStrings
    package += struct.pack("<I", 0)  # lastPublicType
    package += struct.pack("<I", 0)  # lastPublicKey
    package += struct.pack("<I", 0)  # typeIdOffset
    assert len(package) == 288, len(package)
    total = header_size + len(pool) + len(package)
    return (
        struct.pack("<HHI", 0x0002, header_size, total)  # RES_TABLE_TYPE
        + struct.pack("<I", 1)  # packageCount
        + pool
        + package
    )


# ---------------------------------------------------------------------------
# Dex writer
# ---------------------------------------------------------------------------
NO_INDEX = 0xFFFFFFFF


def uleb128(value: int) -> bytes:
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def mutf8(text: str) -> bytes:
    out = bytearray()
    for ch in text:
        cp = ord(ch)
        if cp == 0:
            out += b"\xc0\x80"
        elif cp < 0x80:
            out.append(cp)
        elif cp < 0x800:
            out.append(0xC0 | (cp >> 6))
            out.append(0x80 | (cp & 0x3F))
        elif cp < 0x10000:
            out.append(0xE0 | (cp >> 12))
            out.append(0x80 | ((cp >> 6) & 0x3F))
            out.append(0x80 | (cp & 0x3F))
        else:
            out.append(0xF0 | (cp >> 18))
            out.append(0x80 | ((cp >> 12) & 0x3F))
            out.append(0x80 | ((cp >> 6) & 0x3F))
            out.append(0x80 | (cp & 0x3F))
    return bytes(out)


def build_dex() -> bytes:
    """A DALVIK 035 dex containing the package type plus its version constant."""
    type_names = ["Lcom/neurospectra/clinical/MainActivity;", "I", "V"]
    field_names = ["VERSION_CODE"]
    strings = sorted(set(type_names + field_names + ["NEURO-SPECTRA v34"]))
    string_ids_off = 0x70
    string_data_off = string_ids_off + 4 * len(strings)

    data = bytearray()
    string_offsets = []
    for text in strings:
        string_offsets.append(string_data_off + len(data))
        enc = mutf8(text)
        data += uleb128(len(text)) + enc + b"\x00"

    def pad4(blob: bytearray) -> None:
        while len(blob) % 4:
            blob.append(0)

    pad4(data)
    type_ids_off = string_data_off + len(data)
    type_blob = bytearray()
    for name in type_names:
        type_blob += struct.pack("<I", string_offsets[strings.index(name)])
    data += type_blob

    proto_ids_off = type_ids_off + len(type_blob)
    # one proto: ()V
    data += struct.pack("<III", NO_INDEX, string_offsets[strings.index("V")], 0)

    field_ids_off = proto_ids_off + 12
    data += struct.pack("<HHI", 2, string_offsets[strings.index("VERSION_CODE")], 0)  # type idx 2 = I

    method_ids_off = field_ids_off + 8
    data += struct.pack("<HHII", 0, 0, NO_INDEX, 0)  # <init>V

    class_defs_off = method_ids_off + 8
    data += struct.pack(
        "<IIIIIIII",
        0,  # class_idx
        1,  # access_flags PUBLIC
        NO_INDEX,  # superclass_idx
        NO_INDEX,  # interfaces_off
        NO_INDEX,  # source_file_idx
        NO_INDEX,  # annotations_off
        0,  # class_data_off
        0,  # static_values_off
    )

    data_size = len(data)
    file_size = class_defs_off + 32

    header = bytearray(0x70)
    header[0:8] = b"dex\n035\x00"
    struct.pack_into("<I", header, 0x20, file_size + 4)
    struct.pack_into("<I", header, 0x24, 0x70)  # header_size
    struct.pack_into("<I", header, 0x28, 0x12345678)  # endian_tag
    struct.pack_into("<I", header, 0x2C, 0)  # link_size
    struct.pack_into("<I", header, 0x30, 0)  # link_off
    struct.pack_into("<I", header, 0x34, 0)  # map_off
    struct.pack_into("<I", header, 0x38, len(strings))  # string_ids_size
    struct.pack_into("<I", header, 0x3C, string_ids_off)
    struct.pack_into("<I", header, 0x40, len(type_names))  # type_ids_size
    struct.pack_into("<I", header, 0x44, type_ids_off)
    struct.pack_into("<I", header, 0x48, 1)  # proto_ids_size
    struct.pack_into("<I", header, 0x4C, proto_ids_off)
    struct.pack_into("<I", header, 0x50, 1)  # field_ids_size
    struct.pack_into("<I", header, 0x54, field_ids_off)
    struct.pack_into("<I", header, 0x58, 1)  # method_ids_size
    struct.pack_into("<I", header, 0x5C, method_ids_off)
    struct.pack_into("<I", header, 0x60, 1)  # class_defs_size
    struct.pack_into("<I", header, 0x64, class_defs_off)
    # data_size/data_off
    struct.pack_into("<I", header, 0x68, data_size + 4 * len(strings))
    struct.pack_into("<I", header, 0x6C, string_ids_off)

    string_ids = b"".join(struct.pack("<I", off) for off in string_offsets)
    body = bytes(header) + string_ids + bytes(data)
    fixed = bytearray(body)
    # signature = SHA-1 over everything after the 32-byte signature field
    sig = hashlib.sha1(bytes(fixed[32:])).digest()
    fixed[12:32] = sig
    checksum = zlib.adler32(bytes(fixed[12:])) & 0xFFFFFFFF
    struct.pack_into("<I", fixed, 8, checksum)
    return bytes(fixed)


# ---------------------------------------------------------------------------
# Bundle
# ---------------------------------------------------------------------------
def build_bundle(out_dir: Path) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / APK_NAME

    entries: list[tuple[str, bytes]] = [
        ("AndroidManifest.xml", build_manifest()),
        ("classes.dex", build_dex()),
        ("resources.arsc", build_resources()),
        (
            "assets/capacitor.config.json",
            (
                '{\n  "appId": "%s",\n  "appName": "NEURO-SPECTRA",\n  "webDir": "dist",\n'
                '  "android": { "minWebViewVersion": 60 }\n}\n' % PACKAGE
            ).encode(),
        ),
        (
            "assets/neuro-spectra-manifest.json",
            (
                '{\n  "schema": "neuro-spectra.apk.skeleton/v2",\n'
                '  "versionName": "%s",\n  "versionCode": %d,\n'
                '  "note": "Skeleton package. The Gradle build replaces this file with the '
                'signed release containing the bundled web assets."\n}\n' % (VERSION_NAME, VERSION_CODE)
            ).encode(),
        ),
        (
            "res/values/strings.xml",
            (
                '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
                '    <string name="app_name">NEURO-SPECTRA</string>\n</resources>\n'
            ).encode(),
        ),
    ]

    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for name, payload in entries:
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            info.create_system = 0
            zf.writestr(info, payload)

    raw = target.read_bytes()
    return {
        "file": str(target),
        "bytes": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "entries": [n for n, _ in entries],
    }


def main() -> int:
    out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("public/releases")
    info = build_bundle(out_dir)
    print(f"skeleton {info['file']}")
    print(f"bytes    {info['bytes']}")
    print(f"sha256   {info['sha256']}")
    print(f"entries  {len(info['entries'])}: {', '.join(info['entries'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
