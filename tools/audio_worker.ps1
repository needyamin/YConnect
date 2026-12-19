param(
  [string]$Dir = "data\staging\audio",
  [int]$ChunkMs = 100,
  [int]$MaxChunks = 12
)

# Persistent system-audio loopback worker for YConnect screen view.
# Captures what the PC is playing (WASAPI loopback on the default render
# device) and writes 16-bit little-endian PCM chunks to -Dir as
#   audio_00000001.pcm, audio_00000002.pcm, ...
# The node polls that folder during a screen session, deletes each chunk right
# after sending it to the phone, and prepends the 4-byte "YCAU" header.
#
# Protocol on stdout:
#   worker -> node : ready <sampleRate> <channels>   (s16le PCM)
#   worker -> node : err <message>                   (then exits)
#
# No external tools are needed: the capture client is a small inline C#
# WASAPI loopback implementation (IMMDeviceEnumerator -> IAudioClient ->
# IAudioCaptureClient) compiled by Add-Type. Mix formats other than 32-bit
# float / 16-bit PCM are rejected with a clear error; when the PC plays
# nothing the worker still emits silence chunks so phone playback stays in
# real time.

$ErrorActionPreference = "Stop"

$audioSrc = @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace YcLoopback {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  internal class MMDeviceEnumeratorComObject { }

  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
    int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
    int RegisterEndpointNotificationCallback(IntPtr client);
    int UnregisterEndpointNotificationCallback(IntPtr client);
  }

  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDevice {
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    int OpenPropertyStore(int stgmAccess, out IntPtr ppProperties);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
    int GetState(out int pdwState);
  }

  [Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IAudioClient {
    int Initialize(int ShareMode, int StreamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr AudioSessionGuid);
    int GetBufferSize(out int pNumBufferFrames);
    int GetStreamLatency(out long phnsLatency);
    int GetCurrentPadding(out int pNumPaddingFrames);
    int IsFormatSupported(int ShareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
    int GetMixFormat(out IntPtr ppDeviceFormat);
    int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
    int Start();
    int Stop();
    int Reset();
    int SetEventHandle(IntPtr eventHandle);
    int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
  }

  [Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IAudioCaptureClient {
    int GetBuffer(out IntPtr ppData, out int pNumFramesToRead, out int pdwFlags, out long pu64DevicePosition, out long pu64QPCPosition);
    int ReleaseBuffer(int NumFramesRead);
    int GetNextPacketSize(out int pNumFramesInNextPacket);
  }

  [StructLayout(LayoutKind.Sequential, Pack = 1)]
  internal struct WAVEFORMATEX {
    public ushort wFormatTag;
    public ushort nChannels;
    public uint nSamplesPerSec;
    public uint nAvgBytesPerSec;
    public ushort nBlockAlign;
    public ushort wBitsPerSample;
    public ushort cbSize;
  }

  public sealed class Capture : IDisposable {
    private IMMDeviceEnumerator enumerator;
    private IMMDevice device;
    private IAudioClient client;
    private IAudioCaptureClient capture;
    private IntPtr fmtPtr = IntPtr.Zero;
    private bool started;
    private int inTag, inCh, inRate, inBits, inBlock;
    public int Rate;
    public int Channels;

    public void Open() {
      enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
      int hr = enumerator.GetDefaultAudioEndpoint(0, 1, out device);
      if (hr != 0) throw new COMException("No audio output device is available (0x" + hr.ToString("X8") + ")", hr);
      Guid iid = typeof(IAudioClient).GUID;
      object o;
      hr = device.Activate(ref iid, 23, IntPtr.Zero, out o);
      if (hr != 0) throw new COMException("Audio device activate failed (0x" + hr.ToString("X8") + ")", hr);
      client = (IAudioClient)o;
      hr = client.GetMixFormat(out fmtPtr);
      if (hr != 0) throw new COMException("Audio mix format unavailable (0x" + hr.ToString("X8") + ")", hr);
      WAVEFORMATEX wf = (WAVEFORMATEX)Marshal.PtrToStructure(fmtPtr, typeof(WAVEFORMATEX));
      inTag = wf.wFormatTag; inCh = wf.nChannels; inRate = (int)wf.nSamplesPerSec;
      inBits = wf.wBitsPerSample; inBlock = wf.nBlockAlign;
      if (inTag == 0xFFFE && wf.cbSize >= 22) inTag = Marshal.ReadInt16(fmtPtr, 24);
      if (inTag == 3) {
        if (inBits != 32) throw new Exception("Unsupported float mix format (" + inBits + " bit)");
      } else if (inTag == 1) {
        if (inBits != 16) throw new Exception("Unsupported PCM mix format (" + inBits + " bit)");
      } else {
        throw new Exception("Unsupported audio mix format (tag " + inTag + ")");
      }
      if (inCh < 1 || inRate < 8000) throw new Exception("Unsupported audio device format");
      // AUDCLNT_SHAREMODE_SHARED = 0, AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000
      hr = client.Initialize(0, 0x00020000, 2000000, 0, fmtPtr, IntPtr.Zero);
      if (hr != 0) throw new COMException("Audio loopback initialize failed (0x" + hr.ToString("X8") + ")", hr);
      Guid ciid = typeof(IAudioCaptureClient).GUID;
      object co;
      hr = client.GetService(ref ciid, out co);
      if (hr != 0) throw new COMException("Audio capture service unavailable (0x" + hr.ToString("X8") + ")", hr);
      capture = (IAudioCaptureClient)co;
      Rate = inRate;
      Channels = inCh > 2 ? 2 : inCh;
      hr = client.Start();
      if (hr != 0) throw new COMException("Audio capture start failed (0x" + hr.ToString("X8") + ")", hr);
      started = true;
    }

    // Returns exactly ms milliseconds of s16le PCM (Rate / Channels).
    // Silence is padded when the PC is not playing anything or the loopback
    // endpoint delivers no packets, so playback timing on the phone is steady.
    public byte[] Read(int ms) {
      int target = (int)((long)Rate * ms / 1000);
      int outCh = Channels;
      byte[] outBytes = new byte[target * outCh * 2];
      int produced = 0;
      int idle = 0;
      int maxIdle = ms + 1500;
      while (produced < target) {
        int packet = 0;
        int hr = capture.GetNextPacketSize(out packet);
        if (hr != 0) throw new COMException("Audio capture failed (0x" + hr.ToString("X8") + ")", hr);
        if (packet <= 0) {
          if (idle >= maxIdle) break;
          Thread.Sleep(4);
          idle += 4;
          continue;
        }
        idle = 0;
        IntPtr data;
        int frames;
        int flags;
        long devPos, qpcPos;
        hr = capture.GetBuffer(out data, out frames, out flags, out devPos, out qpcPos);
        if (hr != 0) throw new COMException("Audio capture buffer failed (0x" + hr.ToString("X8") + ")", hr);
        try {
          if (frames > 0 && (flags & 2) == 0 && data != IntPtr.Zero) {
            int take = frames;
            if (produced + take > target) take = target - produced;
            if (inTag == 3) {
              float[] tmp = new float[frames * inCh];
              Marshal.Copy(data, tmp, 0, tmp.Length);
              for (int f = 0; f < take; f++) {
                int o = (produced + f) * outCh * 2;
                for (int c = 0; c < outCh; c++) {
                  float v = tmp[f * inCh + c];
                  if (v > 1f) v = 1f;
                  if (v < -1f) v = -1f;
                  short s = (short)(v * 32767f);
                  outBytes[o + c * 2] = (byte)(s & 0xFF);
                  outBytes[o + c * 2 + 1] = (byte)((s >> 8) & 0xFF);
                }
              }
            } else {
              short[] tmp = new short[frames * inCh];
              Marshal.Copy(data, tmp, 0, tmp.Length);
              for (int f = 0; f < take; f++) {
                int o = (produced + f) * outCh * 2;
                for (int c = 0; c < outCh; c++) {
                  short s = tmp[f * inCh + c];
                  outBytes[o + c * 2] = (byte)(s & 0xFF);
                  outBytes[o + c * 2 + 1] = (byte)((s >> 8) & 0xFF);
                }
              }
            }
            produced += take;
          }
        } finally {
          capture.ReleaseBuffer(frames);
        }
      }
      if (produced >= target) return outBytes;
      // Short read (endpoint idle): pad the rest with silence.
      byte[] padded = new byte[target * outCh * 2];
      Buffer.BlockCopy(outBytes, 0, padded, 0, produced * outCh * 2);
      return padded;
    }

    public void Dispose() {
      try { if (started && client != null) client.Stop(); } catch { }
      started = false;
      try { if (fmtPtr != IntPtr.Zero) Marshal.FreeCoTaskMem(fmtPtr); } catch { }
      fmtPtr = IntPtr.Zero;
      try { if (capture != null) Marshal.ReleaseComObject(capture); } catch { }
      try { if (client != null) Marshal.ReleaseComObject(client); } catch { }
      try { if (device != null) Marshal.ReleaseComObject(device); } catch { }
      try { if (enumerator != null) Marshal.ReleaseComObject(enumerator); } catch { }
      capture = null; client = null; device = null; enumerator = null;
    }
  }
}
'@

function Say([string]$line) {
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}

$cap = $null
try {
  Add-Type -TypeDefinition $audioSrc -Language CSharp
  if (-not (Test-Path -LiteralPath $Dir)) {
    New-Item -ItemType Directory -Force -Path $Dir | Out-Null
  }
  # Drop chunks left over from a previous session.
  Get-ChildItem -LiteralPath $Dir -Filter "audio_*" -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

  $cap = New-Object YcLoopback.Capture
  $cap.Open()
  Say ("ready {0} {1}" -f $cap.Rate, $cap.Channels)

  $seq = 1
  $sincePrune = 0
  while ($true) {
    $pcm = $cap.Read($ChunkMs)
    $name = "audio_{0:D8}" -f $seq
    $tmp = Join-Path $Dir ($name + ".tmp")
    $dst = Join-Path $Dir ($name + ".pcm")
    [System.IO.File]::WriteAllBytes($tmp, $pcm)
    Move-Item -LiteralPath $tmp -Destination $dst -Force
    $seq++
    $sincePrune++
    if ($sincePrune -ge 10) {
      $sincePrune = 0
      $files = @(Get-ChildItem -LiteralPath $Dir -Filter "audio_*.pcm" -File -ErrorAction SilentlyContinue | Sort-Object Name)
      if ($files.Count -gt $MaxChunks) {
        $drop = $files.Count - $MaxChunks
        for ($i = 0; $i -lt $drop; $i++) {
          Remove-Item -LiteralPath $files[$i].FullName -Force -ErrorAction SilentlyContinue
        }
      }
    }
  }
} catch {
  $msg = $_.Exception.Message -replace "[\r\n]+", " "
  Say ("err " + $msg)
  if ($cap -ne $null) { try { $cap.Dispose() } catch { } }
  exit 1
}
