// Finds the newest pictures of the project and writes each, made small, as one line of output:
//   BILD <tab> path <tab> time in ms <tab> width <tab> height <tab> JPEG as base64
// one that is no picture to look at as
//   STOFF <tab> path|time
// and at the end which pictures there are, the newest first:
//   LISTE <tab> path|time <tab> path|time ...
// It looks once and is gone; sources.ts starts it again. scripts/photo.sh is the same for the Mac, but stays.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text;

static class Pictures {
  const int WIDE = 800, HIGH = 1000, KEEP = 12;
  // The panel draws a picture within a drawing of at most 131072 characters.
  const int MOST = 94000;
  const long PIXELS = 120000000;

  static readonly HashSet<string> SKIP = new HashSet<string>(new[] {
    "Binaries", "Intermediate", "DerivedDataCache", "node_modules", "Content", "Engine", "Cooked", "StagedBuilds", "Config", "ShaderDebugInfo", "Shaders", "Autosaves", "Logs", "Crashes", "Temp"
  }, StringComparer.OrdinalIgnoreCase);
  static readonly HashSet<string> KINDS = new HashSet<string>(new[] { ".png", ".jpg", ".jpeg" }, StringComparer.OrdinalIgnoreCase);
  static readonly ImageCodecInfo JPEG = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);

  struct Found { public string Path; public long At; }

  static List<Found> Find(string root) {
    List<Found> found = new List<Found>();
    Stack<DirectoryInfo> todo = new Stack<DirectoryInfo>();
    todo.Push(new DirectoryInfo(root));
    while (todo.Count > 0) {
      try {
        foreach (FileSystemInfo x in todo.Pop().EnumerateFileSystemInfos()) {
          DirectoryInfo dir = x as DirectoryInfo;
          if (dir == null) {
            if (KINDS.Contains(x.Extension)) found.Add(new Found { Path = x.FullName, At = new DateTimeOffset(x.LastWriteTimeUtc).ToUnixTimeMilliseconds() });
          } else if (dir.Name[0] != '.' && !SKIP.Contains(dir.Name) && (dir.Attributes & FileAttributes.ReparsePoint) == 0) todo.Push(dir);
        }
      } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }
    found.Sort((a, b) => b.At.CompareTo(a.At));
    return found;
  }

  /** The picture's line, or nothing where it is not one to look at. Throws while it is still being written. */
  static string Small(Found file) {
    using (FileStream stream = new FileStream(file.Path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
    using (Image image = Image.FromStream(stream, false, false)) {
      int w = image.Width, h = image.Height;
      // Icons and textures (square, a power of two) are material, not pictures to look at.
      if (w < 320 || h < 160 || (w == h && (w & (w - 1)) == 0) || (long)w * h > PIXELS) return null;
      double scale = Math.Min(1.0, Math.Min((double)WIDE / w, (double)HIGH / h));
      using (Bitmap small = new Bitmap(Math.Max(1, (int)(w * scale)), Math.Max(1, (int)(h * scale)), PixelFormat.Format24bppRgb)) {
        using (Graphics g = Graphics.FromImage(small))
        using (ImageAttributes edges = new ImageAttributes()) {
          edges.SetWrapMode(WrapMode.TileFlipXY);
          g.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g.PixelOffsetMode = PixelOffsetMode.HighQuality;
          g.DrawImage(image, new Rectangle(0, 0, small.Width, small.Height), 0, 0, w, h, GraphicsUnit.Pixel, edges);
        }
        using (MemoryStream packed = new MemoryStream())
        using (EncoderParameters how = new EncoderParameters(1)) {
          // A busy picture is packed a little tighter.
          foreach (long quality in new long[] { 86, 78, 68, 56, 42, 28 }) {
            packed.SetLength(0);
            how.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
            small.Save(packed, JPEG, how);
            if (packed.Length <= MOST) break;
          }
          return string.Join("\t", "BILD", file.Path, file.At, w, h, Convert.ToBase64String(packed.GetBuffer(), 0, (int)packed.Length));
        }
      }
    }
  }

  /** Looks once. What it said before comes back on stdin, a line each: `+key` for a picture, `-key` for material. */
  public static void Look(string root, TextWriter output) {
    Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.BelowNormal;
    HashSet<string> known = new HashSet<string>();
    using (StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)))
      for (string line; (line = input.ReadLine()) != null; ) known.Add(line);
    List<string> list = new List<string>();
    foreach (Found file in Find(root)) {
      if (list.Count >= KEEP) break;
      string key = file.Path + "|" + file.At;
      if (known.Contains("-" + key)) continue;
      if (!known.Contains("+" + key)) {
        string line;
        // Still being written, or broken: the next look tries again. GDI+ reports either in its own ways.
        try { line = Small(file); } catch (Exception) { continue; }
        output.WriteLine(line ?? "STOFF\t" + key);
        if (line == null) continue;
      }
      list.Add(key);
    }
    output.WriteLine("LISTE\t" + string.Join("\t", list));
  }
}
