# YConnect - stamp Windows version-resource strings on a built executable.
#
# spid3r build sets ProductName / FileDescription / FileVersion / ProductVersion,
# but its version resource has no CompanyName or LegalCopyright. Windows shows
# "Company" from CompanyName on the .exe Details tab, so build.ps1 calls this
# script after building YConnect.exe to write the publisher (ANSNEW TECH.).
#
# The resource is read with the Win32 resource API, the VS_VERSIONINFO tree is
# rebuilt with the new StringFileInfo entries, and the result is written back
# with UpdateResource on a temp copy that replaces the original only on success.
#
# Usage:  powershell -ExecutionPolicy Bypass -File tools\set-exe-info.ps1 -Path dist\YConnect-0.1.0-win-x64\YConnect.exe
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$Company = "ANSNEW TECH.",
  [string]$Copyright = "Copyright (c) 2026 ANSNEW TECH. MIT license",
  [string]$Product = "",
  [string]$Description = ""
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path -LiteralPath $Path)) { throw ("set-exe-info: file not found: " + $Path) }
$Path = (Resolve-Path -LiteralPath $Path).Path

$cs = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class YcVersionInfo
{
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr LoadLibraryExW(string lpFileName, IntPtr hFile, uint dwFlags);
    [DllImport("kernel32", SetLastError = true)]
    static extern bool FreeLibrary(IntPtr hModule);
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr FindResourceW(IntPtr hModule, IntPtr lpName, IntPtr lpType);
    [DllImport("kernel32", SetLastError = true)]
    static extern uint SizeofResource(IntPtr hModule, IntPtr hResInfo);
    [DllImport("kernel32", SetLastError = true)]
    static extern IntPtr LoadResource(IntPtr hModule, IntPtr hResInfo);
    [DllImport("kernel32", SetLastError = true)]
    static extern IntPtr LockResource(IntPtr hResData);
    delegate bool EnumResLangProc(IntPtr hModule, IntPtr lpType, IntPtr lpName, ushort wIDLanguage, IntPtr lParam);
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool EnumResourceLanguagesW(IntPtr hModule, IntPtr lpType, IntPtr lpName, EnumResLangProc lpEnumFunc, IntPtr lParam);
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr BeginUpdateResourceW(string pFileName, bool bDeleteExistingResources);
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);
    [DllImport("kernel32", SetLastError = true)]
    static extern bool EndUpdateResourceW(IntPtr hUpdate, bool fDiscard);

    const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
    const int RT_VERSION = 16;
    const int ID_VERSION = 1;

    class Node
    {
        public ushort wLength;
        public ushort wValueLength;
        public ushort wType;
        public string key;
        public byte[] value;
        public int start;
        public List<Node> children = new List<Node>();
    }

    static int Align4(int v) { return (v + 3) & ~3; }

    static string ReadZ(byte[] d, ref int p, int limit)
    {
        int s = p;
        while (p + 1 < limit)
        {
            if (d[p] == 0 && d[p + 1] == 0) { break; }
            p += 2;
        }
        string str = Encoding.Unicode.GetString(d, s, p - s);
        p += 2;
        return str;
    }

    static Node Parse(byte[] d, int off, int limit)
    {
        Node n = new Node();
        n.start = off;
        n.wLength = BitConverter.ToUInt16(d, off);
        n.wValueLength = BitConverter.ToUInt16(d, off + 2);
        n.wType = BitConverter.ToUInt16(d, off + 4);
        int end = off + n.wLength;
        if (end > limit) { end = limit; }
        int p = off + 6;
        n.key = ReadZ(d, ref p, end);
        p = Align4(p);
        if (n.wValueLength > 0)
        {
            int vbytes = n.wType == 1 ? n.wValueLength * 2 : n.wValueLength;
            if (p + vbytes > end) { vbytes = Math.Max(0, end - p); }
            n.value = new byte[vbytes];
            Array.Copy(d, p, n.value, 0, vbytes);
            p += vbytes;
            p = Align4(p);
        }
        while (p + 6 <= end)
        {
            int clen = BitConverter.ToUInt16(d, p);
            if (clen < 6) { break; }
            Node c = Parse(d, p, end);
            n.children.Add(c);
            p += c.wLength;
            p = Align4(p);
        }
        return n;
    }

    static byte[] Build(ushort wValueLength, ushort wType, string key, byte[] value, List<byte[]> children)
    {
        MemoryStream ms = new MemoryStream();
        BinaryWriter w = new BinaryWriter(ms);
        w.Write((ushort)0);
        w.Write(wValueLength);
        w.Write(wType);
        w.Write(Encoding.Unicode.GetBytes(key));
        w.Write((ushort)0);
        while (ms.Length % 4 != 0) { w.Write((byte)0); }
        if (value != null && value.Length > 0) { w.Write(value); while (ms.Length % 4 != 0) { w.Write((byte)0); } }
        if (children != null)
        {
            foreach (byte[] c in children)
            {
                w.Write(c);
                while (ms.Length % 4 != 0) { w.Write((byte)0); }
            }
        }
        byte[] bytes = ms.ToArray();
        ushort len = (ushort)bytes.Length;
        bytes[0] = (byte)(len & 0xFF);
        bytes[1] = (byte)((len >> 8) & 0xFF);
        return bytes;
    }

    static byte[] StringEntry(string key, string val)
    {
        byte[] v = Encoding.Unicode.GetBytes(val + "\0");
        return Build((ushort)(val.Length + 1), 1, key, v, null);
    }

    static byte[] StringTable(string tableKey, List<KeyValuePair<string, string>> entries)
    {
        List<byte[]> kids = new List<byte[]>();
        foreach (KeyValuePair<string, string> e in entries) { kids.Add(StringEntry(e.Key, e.Value)); }
        return Build(0, 1, tableKey, null, kids);
    }

    static bool Set(List<KeyValuePair<string, string>> entries, string key, string val)
    {
        for (int i = 0; i < entries.Count; i++)
        {
            if (string.Equals(entries[i].Key, key, StringComparison.OrdinalIgnoreCase))
            {
                if (entries[i].Value == val) { return false; }
                entries[i] = new KeyValuePair<string, string>(entries[i].Key, val);
                return true;
            }
        }
        entries.Add(new KeyValuePair<string, string>(key, val));
        return true;
    }

    static byte[] ReadVersionResource(string path, out ushort lang)
    {
        lang = 0;
        IntPtr h = LoadLibraryExW(path, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE);
        if (h == IntPtr.Zero) { throw new Exception("LoadLibraryEx failed: " + Marshal.GetLastWin32Error()); }
        try
        {
            IntPtr name = new IntPtr(ID_VERSION);
            IntPtr type = new IntPtr(RT_VERSION);
            List<ushort> langs = new List<ushort>();
            EnumResourceLanguagesW(h, type, name, delegate(IntPtr hm, IntPtr t, IntPtr n, ushort l, IntPtr lp)
            {
                langs.Add(l);
                return true;
            }, IntPtr.Zero);
            if (langs.Count == 0) { throw new Exception("no RT_VERSION resource found in " + path); }
            lang = langs[0];
            IntPtr res = FindResourceW(h, name, type);
            if (res == IntPtr.Zero) { throw new Exception("FindResource failed: " + Marshal.GetLastWin32Error()); }
            uint size = SizeofResource(h, res);
            IntPtr data = LoadResource(h, res);
            IntPtr ptr = LockResource(data);
            if (size == 0 || ptr == IntPtr.Zero) { throw new Exception("version resource is empty"); }
            byte[] blob = new byte[size];
            Marshal.Copy(ptr, blob, 0, (int)size);
            return blob;
        }
        finally { FreeLibrary(h); }
    }

    // End of the PE image (headers + sections). spid3r appends its bundled runtime
    // and bytecode payload as an overlay after the last section; UpdateResource
    // rewrites only the PE and drops that overlay, so we re-append it afterwards.
    static int PeImageEnd(byte[] d)
    {
        if (d.Length < 0x40) { throw new Exception("file is too small to be a PE image"); }
        int pe = BitConverter.ToInt32(d, 0x3C);
        if (pe <= 0 || pe + 24 > d.Length || d[pe] != (byte)'P' || d[pe + 1] != (byte)'E') { throw new Exception("not a PE image"); }
        int nsec = BitConverter.ToUInt16(d, pe + 6);
        int optsz = BitConverter.ToUInt16(d, pe + 20);
        int secs = pe + 24 + optsz;
        int end = 0;
        for (int i = 0; i < nsec; i++)
        {
            int o = secs + i * 40;
            if (o + 40 > d.Length) { break; }
            uint rsz = BitConverter.ToUInt32(d, o + 16);
            uint ro = BitConverter.ToUInt32(d, o + 20);
            long e = (long)ro + rsz;
            if (e > end && e <= d.Length) { end = (int)e; }
        }
        return end;
    }

    public static string Patch(string path, string company, string copyright, string product, string description)
    {
        byte[] orig = File.ReadAllBytes(path);
        int peEnd = PeImageEnd(orig);
        int overlayLen = orig.Length - peEnd;
        byte[] overlay = new byte[overlayLen];
        if (overlayLen > 0) { Array.Copy(orig, peEnd, overlay, 0, overlayLen); }

        ushort lang;
        byte[] blob = ReadVersionResource(path, out lang);
        Node root = Parse(blob, 0, blob.Length);
        if (!string.Equals(root.key, "VS_VERSION_INFO", StringComparison.Ordinal)) { throw new Exception("unexpected version resource root: " + root.key); }

        Node sfi = null;
        Node vfi = null;
        foreach (Node c in root.children)
        {
            if (c.key == "StringFileInfo") { sfi = c; }
            else if (c.key == "VarFileInfo") { vfi = c; }
        }
        if (sfi == null || sfi.children.Count == 0) { throw new Exception("version resource has no StringFileInfo"); }

        List<byte[]> tables = new List<byte[]>();
        foreach (Node t in sfi.children)
        {
            List<KeyValuePair<string, string>> entries = new List<KeyValuePair<string, string>>();
            foreach (Node s in t.children)
            {
                string val = s.value == null ? "" : Encoding.Unicode.GetString(s.value);
                int z = val.IndexOf('\0');
                if (z >= 0) { val = val.Substring(0, z); }
                entries.Add(new KeyValuePair<string, string>(s.key, val));
            }
            Set(entries, "CompanyName", company);
            if (!string.IsNullOrEmpty(copyright)) { Set(entries, "LegalCopyright", copyright); }
            if (!string.IsNullOrEmpty(product)) { Set(entries, "ProductName", product); }
            if (!string.IsNullOrEmpty(description)) { Set(entries, "FileDescription", description); }
            tables.Add(StringTable(t.key, entries));
        }

        List<byte[]> kids = new List<byte[]>();
        kids.Add(Build(0, 1, "StringFileInfo", null, tables));
        if (vfi != null)
        {
            byte[] raw = new byte[vfi.wLength];
            Array.Copy(blob, vfi.start, raw, 0, vfi.wLength);
            kids.Add(raw);
        }
        byte[] fixedInfo = root.value == null ? new byte[0] : root.value;
        byte[] rebuilt = Build(root.wValueLength, root.wType, root.key, fixedInfo, kids);

        string tmp = path + ".tmp";
        File.Copy(path, tmp, true);
        IntPtr hUpd = BeginUpdateResourceW(tmp, false);
        if (hUpd == IntPtr.Zero) { throw new Exception("BeginUpdateResource failed: " + Marshal.GetLastWin32Error()); }
        bool ok = UpdateResourceW(hUpd, new IntPtr(RT_VERSION), new IntPtr(ID_VERSION), lang, rebuilt, (uint)rebuilt.Length);
        if (!ok)
        {
            int err = Marshal.GetLastWin32Error();
            EndUpdateResourceW(hUpd, true);
            File.Delete(tmp);
            throw new Exception("UpdateResource failed: " + err);
        }
        if (!EndUpdateResourceW(hUpd, false))
        {
            int err = Marshal.GetLastWin32Error();
            try { File.Delete(tmp); } catch { }
            throw new Exception("EndUpdateResource failed: " + err);
        }
        if (overlayLen > 0)
        {
            using (FileStream fs = new FileStream(tmp, FileMode.Append, FileAccess.Write))
            {
                fs.Write(overlay, 0, overlay.Length);
            }
        }
        File.Copy(tmp, path, true);
        File.Delete(tmp);
        return "lang=0x" + lang.ToString("x4") + " size=" + rebuilt.Length + " overlay=" + overlayLen;
    }
}
'@

if (-not ("YcVersionInfo" -as [type])) {
  Add-Type -TypeDefinition $cs -Language CSharp
}

$res = [YcVersionInfo]::Patch($Path, $Company, $Copyright, $Product, $Description)
Write-Host ("exe-info: patched " + (Split-Path -Leaf $Path) + " (" + $res + ")")

$vi = (Get-Item -LiteralPath $Path).VersionInfo
Write-Host ("exe-info: CompanyName='" + $vi.CompanyName + "' ProductName='" + $vi.ProductName + "' LegalCopyright='" + $vi.LegalCopyright + "' Version=" + $vi.ProductVersion)
if ($vi.CompanyName -ne $Company) { throw ("set-exe-info: CompanyName did not stick (got '" + $vi.CompanyName + "')") }
