// The popup's window: always on top, with its own bar for a title bar. It paints the page src/popup.ts sends and says
// what is pressed; that file names the lines. It closes when stdin ends, so it never outlives Orca.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

public class PopupWindow : Form {
  const int WIDTH = 380, HEIGHT = 760, MARGIN = 12, GRIP = 4, BAR = 32, GAP = 8, SCROLL = 6;
  const int WM_SETTINGCHANGE = 0x1A, WM_NCCALCSIZE = 0x83, WM_NCHITTEST = 0x84, WM_DPICHANGED = 0x2E0;
  const int HTCLIENT = 1, HTCAPTION = 2, HTTOP = 12, TOPMOST = 0x8, NOACTIVATE = 0x8000000, SRCCOPY = 0x00CC0020;

  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER {
    public int Size, Width, Height;
    public short Planes, BitCount;
    public int Compression, SizeImage, XPelsPerMeter, YPelsPerMeter, ClrUsed, ClrImportant;
  }
  [DllImport("user32.dll")] static extern int GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern int GetSystemMetricsForDpi(int index, int dpi);
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(int what, int a, out bool value, int c);
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFOHEADER bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int rop);
  [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attribute, ref int value, int size);

  class Piece {
    public string Key, Label;
    public float X, Y, Width, Height;
    public bool IsButton;
    public List<Svg> Images = new List<Svg>();
  }

  readonly TextWriter output;
  readonly System.Windows.Forms.Timer clock = new System.Windows.Forms.Timer(), hush = new System.Windows.Forms.Timer { Interval = 8000 };
  readonly List<Rectangle> pending = new List<Rectangle>(), dirty = new List<Rectangle>();
  List<Piece> pieces = new List<Piece>();
  float pageHeight;
  int dpi = 96, scroll, told = -1;
  // Where the thumb was taken hold of, or less than nothing.
  int held = -1;
  bool isDark, isOverClose, isOverPiece, hasKeys, isLocked, needsFull = true;
  string notice = "", focused = "", pressed = "";
  // One kept back buffer (32bpp PArgb DIB section) so animation ticks paint and BitBlt without WM_PAINT.
  IntPtr memDc, dib, oldBmp;
  Bitmap canvas;
  Graphics canvasG;
  int bufW, bufH;

  public PopupWindow(TextWriter output) {
    this.output = output;
    Text = "AgentCenter";
    AutoScaleMode = AutoScaleMode.None;
    StartPosition = FormStartPosition.Manual;
    // The screen the click came from.
    Location = Screen.FromPoint(Cursor.Position).WorkingArea.Location;
    MinimizeBox = false;
    ShowInTaskbar = false;
    SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.Opaque | ControlStyles.UserPaint, true);
    clock.Tick += (s, e) => Step();
    hush.Tick += (s, e) => Say("");
    SystemEvents.SessionSwitch += OnSessionSwitch;
  }

  // It comes up without taking the keyboard from what the person types into. TopMost would take it, and so does the first
  // window of a process, whatever ShowWithoutActivation says: until it is up it cannot be activated at all.
  bool isUp;
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get {
      CreateParams p = base.CreateParams;
      p.ExStyle |= isUp ? TOPMOST : TOPMOST | NOACTIVATE;
      return p;
    }
  }

  protected override void OnHandleCreated(EventArgs e) {
    base.OnHandleCreated(e);
    TakeDpi(GetDpiForWindow(Handle));
    ApplyTheme();
    Rectangle area = Screen.FromHandle(Handle).WorkingArea;
    int height = Math.Min(Scaled(HEIGHT), area.Height - 2 * Scaled(MARGIN));
    Bounds = new Rectangle(area.Right - Scaled(WIDTH + MARGIN), area.Top + Math.Min(Scaled(40), area.Height - height - Scaled(MARGIN)), Scaled(WIDTH), height);
  }

  protected override void OnShown(EventArgs e) {
    base.OnShown(e);
    isUp = true;
    UpdateStyles();
    Thread reader = new Thread(Listen);
    reader.IsBackground = true;
    reader.Start();
    TellWidth();
  }

  protected override void OnVisibleChanged(EventArgs e) {
    base.OnVisibleChanged(e);
    if (!Visible) clock.Enabled = false; else if (isUp) Step();
  }

  void OnSessionSwitch(object sender, SessionSwitchEventArgs e) {
    if (e.Reason == SessionSwitchReason.SessionLock) Later(() => { isLocked = true; clock.Enabled = false; });
    else if (e.Reason == SessionSwitchReason.SessionUnlock) Later(() => { isLocked = false; Step(); });
  }

  protected override void Dispose(bool disposing) {
    if (disposing) {
      SystemEvents.SessionSwitch -= OnSessionSwitch;
      clock.Dispose();
      hush.Dispose();
      HashSet<Svg> all = new HashSet<Svg>();
      foreach (Piece p in pieces) foreach (Svg image in p.Images) all.Add(image);
      foreach (Svg image in all) image.Dispose();
      pieces.Clear();
    }
    FreeBuffer();
    base.Dispose(disposing);
  }

  bool EnsureBuffer() {
    int w = ClientSize.Width, h = ClientSize.Height;
    if (w <= 0 || h <= 0) return false;
    if (canvas != null && bufW == w && bufH == h) return true;
    FreeBuffer();
    BITMAPINFOHEADER bmi = new BITMAPINFOHEADER { Size = 40, Width = w, Height = -h, Planes = 1, BitCount = 32 };
    IntPtr bits;
    dib = CreateDIBSection(IntPtr.Zero, ref bmi, 0, out bits, IntPtr.Zero, 0);
    if (dib == IntPtr.Zero || bits == IntPtr.Zero) { FreeBuffer(); return false; }
    memDc = CreateCompatibleDC(IntPtr.Zero);
    oldBmp = SelectObject(memDc, dib);
    canvas = new Bitmap(w, h, w * 4, PixelFormat.Format32bppPArgb, bits);
    canvasG = Graphics.FromImage(canvas);
    canvasG.SmoothingMode = SmoothingMode.AntiAlias;
    canvasG.PixelOffsetMode = PixelOffsetMode.HighQuality;
    canvasG.TextRenderingHint = TextRenderingHint.AntiAlias;
    bufW = w;
    bufH = h;
    needsFull = true;
    pending.Clear();
    return true;
  }

  void FreeBuffer() {
    if (canvasG != null) { canvasG.Dispose(); canvasG = null; }
    if (canvas != null) { canvas.Dispose(); canvas = null; }
    if (memDc != IntPtr.Zero) {
      if (oldBmp != IntPtr.Zero) { SelectObject(memDc, oldBmp); oldBmp = IntPtr.Zero; }
      DeleteDC(memDc);
      memDc = IntPtr.Zero;
    }
    if (dib != IntPtr.Zero) { DeleteObject(dib); dib = IntPtr.Zero; }
    bufW = bufH = 0;
  }

  void MarkFull() {
    needsFull = true;
    pending.Clear();
    Invalidate();
  }

  void MarkDirty(Rectangle r) {
    if (needsFull || ClientSize.Width <= 0 || ClientSize.Height <= 0) return;
    r.Intersect(new Rectangle(0, 0, ClientSize.Width, ClientSize.Height));
    if (r.Width <= 0 || r.Height <= 0) return;
    pending.Add(r);
    Invalidate(r);
  }

  static void Merge(List<Rectangle> rects) {
    for (int i = 0; i < rects.Count; i++) {
      for (int j = i + 1; j < rects.Count; j++) {
        if (rects[i].IntersectsWith(rects[j])) {
          rects[i] = Rectangle.Union(rects[i], rects[j]);
          rects.RemoveAt(j);
          j = i;
        }
      }
    }
  }

  float Scale1 { get { return dpi / 96f; } }
  int Scaled(float n) { return (int)Math.Round(n * dpi / 96); }
  int Top1 { get { return Scaled(BAR); } }
  int MostScroll { get { return Math.Max(0, Scaled(pageHeight + GAP) + Top1 - ClientSize.Height); } }

  void TakeDpi(int now) {
    dpi = now;
    MinimumSize = new Size(Scaled(260), Scaled(200));
  }

  void ApplyTheme() {
    object light = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
    isDark = light is int && (int)light == 0;
    int dark = isDark ? 1 : 0;
    BackColor = isDark ? Color.FromArgb(0x1c, 0x1c, 0x1a) : Color.White;
    DwmSetWindowAttribute(Handle, 20, ref dark, 4);
    told = -1;
    TellWidth();
    MarkFull();
  }

  void TellWidth() {
    int width = (int)(ClientSize.Width / Scale1) - 2 * GAP - SCROLL / 2;
    if (width == told || !IsHandleCreated || ClientSize.Width < 50) return;
    told = width;
    output.WriteLine("W\t" + width + "\t" + (isDark ? 1 : 0));
  }

  // --- what is said ----------------------------------------------------------

  void Listen() {
    bool isMoving;
    bool isCalm = SystemParametersInfo(0x1042, 0, out isMoving, 0) && !isMoving;
    Dictionary<string, Svg> images = new Dictionary<string, Svg>();
    List<Piece> page = new List<Piece>();
    HashSet<string> used = new HashSet<string>();
    using (StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false))) {
      string line;
      while ((line = input.ReadLine()) != null) {
        string[] f = line.Split('\t');
        if (f[0] == "I") images[f[1]] = Read(f, isCalm);
        else if (f[0] == "P") {
          Piece p = new Piece { Key = f[1], X = Number(f[2]), Y = Number(f[3]), IsButton = f[4] == "b", Label = f[5] };
          foreach (string id in f[6].Split(',')) {
            used.Add(id);
            Svg image = images[id];
            p.Images.Add(image);
            p.Width += image.Width;
            p.Height = Math.Max(p.Height, image.Height);
          }
          page.Add(p);
        } else if (f[0] == "E") {
          List<Piece> ready = page;
          List<Svg> gone = new List<Svg>();
          foreach (string id in images.Keys.ToList()) if (!used.Contains(id)) { gone.Add(images[id]); images.Remove(id); }
          float height = Number(f[1]);
          Later(() => Show(ready, height, gone));
          page = new List<Piece>();
          used.Clear();
        } else if (f[0] == "N") Later(() => Say(f[1]));
        else if (f[0] == "C") Later(() => { try { Clipboard.SetText(Uri.UnescapeDataString(f[1])); } catch (ExternalException) { Say("The clipboard is in use."); } });
      }
    }
    Later(Close);
  }

  static float Number(string s) { return float.Parse(s, System.Globalization.CultureInfo.InvariantCulture); }

  /** One drawing that cannot be read leaves its place empty; the others still show. */
  static Svg Read(string[] f, bool isCalm) {
    float w = Number(f[2]), h = Number(f[3]);
    try { return new Svg(f[4], w, h, isCalm); } catch (Exception error) {
      Console.Error.WriteLine("A drawing could not be read: " + error.Message);
      return new Svg("<svg/>", w, h, isCalm);
    }
  }

  void Later(Action job) {
    try { BeginInvoke(job); } catch (InvalidOperationException) { }
  }

  void Say(string words) {
    notice = words;
    hush.Stop();
    if (words != "") hush.Start();
    AccessibilityNotifyClients(AccessibleEvents.NameChange, -1);
    MarkFull();
  }

  void Show(List<Piece> page, float height, List<Svg> gone) {
    HashSet<string> before = new HashSet<string>(pieces.Select(Look));
    HashSet<string> now = new HashSet<string>(page.Select(Look));
    foreach (Piece p in pieces) if (!now.Contains(Look(p))) MarkDirty(Place(p));
    foreach (Piece p in page) if (!before.Contains(Look(p))) MarkDirty(Place(p));
    pieces = page;
    if (height != pageHeight) MarkFull();
    pageHeight = height;
    ScrollTo(scroll);
    // The last arrow one way leaves the focus to the other.
    if (focused != "" && Focused1 == null) {
      int i = focused.LastIndexOf(':');
      string[] a = { "up", "down", "newer", "older" }, b = { "down", "up", "older", "newer" };
      int k = Array.IndexOf(a, focused.Substring(i + 1));
      focused = k < 0 ? "" : focused.Substring(0, i + 1) + b[k];
      if (hasKeys) MarkFull();
    }
    foreach (Svg image in gone) image.Dispose();
    Step();
  }
  string Look(Piece p) { return p.Key + "|" + p.X + "|" + p.Y + "|" + string.Join(",", p.Images.Select(i => System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(i))); }

  Rectangle Place(Piece p) {
    int x = Scaled(GAP + p.X), y = Top1 + Scaled(p.Y);
    return new Rectangle(x, y - scroll, Scaled(GAP + p.X + p.Width) - x, Top1 + Scaled(p.Y + p.Height) - y);
  }

  /** Only what moved is painted again, and what is out of sight stands still. */
  void Step() {
    if (isLocked || !IsHandleCreated || !Visible || WindowState == FormWindowState.Minimized || ClientSize.Width <= 0 || ClientSize.Height <= 0) {
      clock.Enabled = false;
      return;
    }
    long now = Environment.TickCount & int.MaxValue;
    bool isSmooth = false;
    int nextMs = int.MaxValue;
    Rectangle view = new Rectangle(0, Top1, ClientSize.Width, ClientSize.Height - Top1);
    dirty.Clear();
    for (int i = 0; i < pieces.Count; i++) {
      Piece p = pieces[i];
      Rectangle place = Place(p);
      if (!place.IntersectsWith(view)) continue;
      float x = GAP + p.X;
      for (int j = 0; j < p.Images.Count; j++) {
        Svg image = p.Images[j];
        int left = Scaled(x), right = Scaled(x += image.Width);
        if (!image.HasMotion) continue;
        bool more;
        int wait;
        List<RectangleF> spots = image.Step(now, out more, out wait);
        isSmooth |= more;
        if (wait < nextMs) nextMs = wait;
        for (int k = 0; k < spots.Count; k++) {
          RectangleF r = spots[k];
          Rectangle box = Rectangle.FromLTRB(
            Math.Max(left, left + (int)(r.X * Scale1) - 1),
            Math.Max(place.Y, place.Y + (int)(r.Y * Scale1) - 1),
            Math.Min(right, left + (int)(r.Right * Scale1) + 2),
            Math.Min(place.Bottom, place.Y + (int)(r.Bottom * Scale1) + 2));
          box.Intersect(view);
          if (box.Width > 0 && box.Height > 0) dirty.Add(box);
        }
      }
    }
    if (dirty.Count > 0) {
      if (needsFull || pending.Count > 0 || !EnsureBuffer()) {
        for (int i = 0; i < dirty.Count; i++) MarkDirty(dirty[i]);
      } else {
        Merge(dirty);
        Rectangle span = dirty[0];
        for (int i = 0; i < dirty.Count; i++) {
          Rectangle r = dirty[i];
          PaintRegion(r);
          if (i > 0) span = Rectangle.Union(span, r);
        }
        IntPtr hdc = GetDC(Handle);
        if (hdc != IntPtr.Zero) {
          try { BitBlt(hdc, span.X, span.Y, span.Width, span.Height, memDc, span.X, span.Y, SRCCOPY); }
          finally { ReleaseDC(Handle, hdc); }
        }
      }
    }
    if (isSmooth) {
      clock.Interval = 33;
      clock.Enabled = true;
    } else if (nextMs < int.MaxValue) {
      clock.Interval = Math.Max(125, Math.Min(nextMs, 60000));
      clock.Enabled = true;
    } else {
      clock.Enabled = false;
    }
  }

  // --- painting --------------------------------------------------------------

  protected override void OnPaint(PaintEventArgs e) {
    if (!EnsureBuffer()) return;
    Rectangle full = new Rectangle(0, 0, bufW, bufH);
    Rectangle clip = Rectangle.Intersect(e.ClipRectangle, full);
    if (clip.Width <= 0 || clip.Height <= 0) return;
    if (needsFull) {
      needsFull = false;
      pending.Clear();
      PaintRegion(full);
    } else if (pending.Count > 0) {
      Merge(pending);
      for (int i = 0; i < pending.Count; i++) PaintRegion(pending[i]);
      pending.Clear();
    }
    IntPtr hdc = e.Graphics.GetHdc();
    try {
      BitBlt(hdc, clip.X, clip.Y, clip.Width, clip.Height, memDc, clip.X, clip.Y, SRCCOPY);
    } finally {
      e.Graphics.ReleaseHdc(hdc);
    }
  }

  void PaintRegion(Rectangle clip) {
    Rectangle full = new Rectangle(0, 0, bufW, bufH);
    clip.Intersect(full);
    if (clip.Width <= 0 || clip.Height <= 0) return;
    Graphics g = canvasG;
    g.ResetTransform();
    g.SetClip(clip);
    g.Clear(BackColor);
    Color ink = isDark ? Color.FromArgb(0xf0, 0xef, 0xec) : Color.FromArgb(0x21, 0x20, 0x1e);

    if (clip.Bottom > Top1) {
      Rectangle body = Rectangle.Intersect(clip, new Rectangle(0, Top1, bufW, bufH - Top1));
      if (body.Width > 0 && body.Height > 0) {
        for (int i = 0; i < pieces.Count; i++) {
          Piece p = pieces[i];
          Rectangle place = Place(p);
          if (!place.IntersectsWith(body)) continue;
          bool clearBelow = true;
          for (int k = 0; k < i; k++) if (Place(pieces[k]).IntersectsWith(place)) { clearBelow = false; break; }
          float x = GAP + p.X;
          for (int j = 0; j < p.Images.Count; j++) {
            Svg image = p.Images[j];
            // On whole pixels, or a seam would show between pieces of one card.
            int left = Scaled(x), right = Scaled(x += image.Width);
            if (left >= body.Right || right <= body.Left) continue;
            Rectangle box = Rectangle.Intersect(body, new Rectangle(left, place.Y, right - left, place.Height));
            if (box.Width <= 0 || box.Height <= 0) continue;
            if (clearBelow) image.PaintCached(g, box, left, place.Y, right - left, place.Height, Scale1, BackColor);
            else {
              g.ResetTransform();
              g.SetClip(box);
              g.TranslateTransform(left, place.Y);
              g.ScaleTransform(Scale1, Scale1);
              image.Paint(g);
            }
          }
          if (hasKeys && p.IsButton && p.Key == focused) {
            g.ResetTransform();
            g.SetClip(body);
            Ring(g, place);
          }
        }
        if (MostScroll > 0) {
          Rectangle thumb = Thumb, near = thumb;
          near.Inflate(1, 1);
          if (near.IntersectsWith(body)) {
            g.ResetTransform();
            g.SetClip(body);
            using (SolidBrush b = new SolidBrush(Color.FromArgb(held >= 0 ? 90 : 46, ink))) Fill(g, b, thumb, 99);
          }
        }
        if (notice != "") {
          g.ResetTransform();
          g.SetClip(body);
          PaintNotice(g, ink);
        }
      }
    }

    if (clip.Top < Top1) {
      Rectangle head = Rectangle.Intersect(clip, new Rectangle(0, 0, bufW, Top1));
      if (head.Width > 0 && head.Height > 0) {
        g.ResetTransform();
        g.SetClip(head);
        g.ScaleTransform(Scale1, Scale1);
        using (SolidBrush clay = new SolidBrush(Color.FromArgb(0xd9, 0x77, 0x57))) Fill(g, clay, new RectangleF(12, 10, 14, 14), 3.5f);
        using (Pen white = new Pen(Color.White, 1.4f) { LineJoin = LineJoin.Round, StartCap = LineCap.Round, EndCap = LineCap.Round })
          g.DrawLines(white, new[] { new PointF(14.3f, 17), new PointF(16.4f, 17), new PointF(17.8f, 13.5f), new PointF(20.2f, 20.5f), new PointF(21.6f, 17), new PointF(23.7f, 17) });
        using (SolidBrush b = new SolidBrush(Color.FromArgb(184, ink))) Svg.Write(g, "AgentCenter", Svg.FontOf(12, 600, false), b, 33, 21.3f);
        RectangleF close = CloseBox;
        if (isOverClose || hasKeys && focused == "close") using (SolidBrush b = new SolidBrush(Color.FromArgb(26, ink))) Fill(g, b, close, 6);
        using (Pen pen = new Pen(Color.FromArgb(isOverClose ? 255 : 140, ink), 1.4f) { StartCap = LineCap.Round, EndCap = LineCap.Round }) {
          float cx = close.X + close.Width / 2, cy = close.Y + close.Height / 2;
          g.DrawLine(pen, cx - 3.2f, cy - 3.2f, cx + 3.2f, cy + 3.2f);
          g.DrawLine(pen, cx + 3.2f, cy - 3.2f, cx - 3.2f, cy + 3.2f);
        }
      }
    }
    g.ResetTransform();
    g.ResetClip();
  }

  static void Fill(Graphics g, Brush b, RectangleF r, float round) {
    using (GraphicsPath p = new GraphicsPath()) {
      Svg.Round(p, r.X, r.Y, r.Width, r.Height, round);
      g.FillPath(b, p);
    }
  }
  void Ring(Graphics g, Rectangle r) {
    using (GraphicsPath p = new GraphicsPath())
    using (Pen pen = new Pen(isDark ? Color.FromArgb(0x7a, 0xa2, 0xf7) : Color.FromArgb(0x3b, 0x6f, 0xe0), Scaled(2))) {
      Svg.Round(p, r.X + Scaled(1), r.Y + Scaled(1), r.Width - Scaled(2), r.Height - Scaled(2), Scaled(7));
      g.DrawPath(pen, p);
    }
  }
  void PaintNotice(Graphics g, Color ink) {
    Font font = Svg.FontOf(12.5f * Scale1, 400, false);
    int width = ClientSize.Width - 2 * Scaled(GAP), pad = Scaled(10);
    float tall = g.MeasureString(notice, font, width - 2 * pad).Height;
    RectangleF box = new RectangleF(Scaled(GAP), ClientSize.Height - Scaled(GAP) - tall - 2 * pad, width, tall + 2 * pad);
    using (SolidBrush b = new SolidBrush(isDark ? Color.FromArgb(0x44, 0x42, 0x3e) : Color.FromArgb(0xd8, 0xd5, 0xcd))) Fill(g, b, box, Scaled(8));
    box.Inflate(-1, -1);
    using (SolidBrush b = new SolidBrush(isDark ? Color.FromArgb(0x26, 0x26, 0x24) : Color.White)) Fill(g, b, box, Scaled(7));
    using (SolidBrush b = new SolidBrush(ink))
    using (GraphicsPath letters = new GraphicsPath()) {
      letters.AddString(notice, font.FontFamily, (int)font.Style, font.Size, new RectangleF(box.X + pad, box.Y + pad, width - 2 * pad, tall + 2), null);
      Svg.Ink(g, letters, b);
    }
  }

  RectangleF CloseBox { get { return new RectangleF(ClientSize.Width / Scale1 - 34, 5, 24, 24); } }
  bool IsClose(Point p) { return CloseBox.Contains(p.X / Scale1, p.Y / Scale1); }

  // --- scrolling -------------------------------------------------------------

  Rectangle Thumb {
    get {
      int room = ClientSize.Height - Top1 - Scaled(4), size = Math.Max(Scaled(28), room * room / Math.Max(1, room + MostScroll));
      int at = MostScroll == 0 ? 0 : (int)((long)(room - size) * scroll / MostScroll);
      return new Rectangle(ClientSize.Width - Scaled(SCROLL), Top1 + at, Scaled(4), size);
    }
  }
  void ScrollTo(int to) {
    to = Math.Max(0, Math.Min(MostScroll, to));
    if (to == scroll) return;
    scroll = to;
    MarkFull();
    Step();
  }
  protected override void OnMouseWheel(MouseEventArgs e) { ScrollTo(scroll - e.Delta * Scaled(80) / 120); }
  protected override void OnResize(EventArgs e) {
    base.OnResize(e);
    ScrollTo(scroll);
    TellWidth();
    MarkFull();
    Step();
  }

  // --- pressing --------------------------------------------------------------

  // The last one lies on top.
  Piece At(Point at) { return at.Y < Top1 ? null : pieces.LastOrDefault(p => p.IsButton && Place(p).Contains(at)); }
  Piece Focused1 { get { return pieces.FirstOrDefault(p => p.IsButton && p.Key == focused); } }

  protected override void OnMouseDown(MouseEventArgs e) {
    base.OnMouseDown(e);
    if (e.Button != MouseButtons.Left) return;
    hasKeys = false;
    if (MostScroll > 0 && e.X >= ClientSize.Width - Scaled(SCROLL + 2) && e.Y > Top1) {
      Rectangle thumb = Thumb;
      held = thumb.Top <= e.Y && e.Y < thumb.Bottom ? e.Y - thumb.Y : thumb.Height / 2;
      Drag(e.Y);
      return;
    }
    Piece p = At(e.Location);
    pressed = IsClose(e.Location) ? "close" : p == null ? "" : p.Key;
    if (p != null) focused = p.Key;
  }
  void Drag(int y) {
    int room = ClientSize.Height - Top1 - Scaled(4) - Thumb.Height;
    if (room > 0) ScrollTo((int)((long)(y - held - Top1) * MostScroll / room));
    MarkDirty(new Rectangle(ClientSize.Width - Scaled(SCROLL), Top1, Scaled(SCROLL), ClientSize.Height - Top1));
  }
  protected override void OnMouseMove(MouseEventArgs e) {
    base.OnMouseMove(e);
    if (held >= 0) { Drag(e.Y); return; }
    bool isClose = IsClose(e.Location), isPiece = At(e.Location) != null;
    if (isClose != isOverClose) MarkDirty(new Rectangle(0, 0, ClientSize.Width, Top1));
    isOverClose = isClose;
    if (isPiece != isOverPiece) Cursor = isPiece ? Cursors.Hand : Cursors.Default;
    isOverPiece = isPiece;
  }
  protected override void OnMouseLeave(EventArgs e) {
    base.OnMouseLeave(e);
    if (isOverClose) MarkDirty(new Rectangle(0, 0, ClientSize.Width, Top1));
    isOverClose = false;
  }
  protected override void OnMouseUp(MouseEventArgs e) {
    base.OnMouseUp(e);
    if (held >= 0) { held = -1; MarkDirty(new Rectangle(ClientSize.Width - Scaled(SCROLL), Top1, Scaled(SCROLL), ClientSize.Height - Top1)); return; }
    Piece p = At(e.Location);
    if (pressed != "" && pressed == (IsClose(e.Location) ? "close" : p == null ? "" : p.Key)) Press(pressed);
    pressed = "";
  }
  void Press(string key) {
    if (key == "close") Close(); else output.WriteLine("A\t" + key);
  }

  protected override bool ProcessCmdKey(ref Message m, Keys key) {
    int page = ClientSize.Height - Top1 - Scaled(40);
    switch (key) {
      case Keys.Tab: Focus1(1); return true;
      case Keys.Tab | Keys.Shift: Focus1(-1); return true;
      case Keys.Enter:
      case Keys.Space: if (hasKeys && focused != "") Press(focused); return true;
      case Keys.Down: ScrollTo(scroll + Scaled(40)); return true;
      case Keys.Up: ScrollTo(scroll - Scaled(40)); return true;
      case Keys.PageDown: ScrollTo(scroll + page); return true;
      case Keys.PageUp: ScrollTo(scroll - page); return true;
      case Keys.Home: ScrollTo(0); return true;
      case Keys.End: ScrollTo(MostScroll); return true;
    }
    return base.ProcessCmdKey(ref m, key);
  }
  void Focus1(int by) {
    List<string> keys = pieces.Where(p => p.IsButton).Select(p => p.Key).ToList();
    keys.Add("close");
    int i = keys.IndexOf(focused);
    focused = keys[i < 0 ? (by > 0 ? 0 : keys.Count - 1) : (i + by + keys.Count) % keys.Count];
    hasKeys = true;
    Piece now = Focused1;
    if (now != null) {
      Rectangle place = Place(now);
      if (place.Top < Top1) ScrollTo(scroll - (Top1 - place.Top)); else if (place.Bottom > ClientSize.Height) ScrollTo(scroll + place.Bottom - ClientSize.Height + Scaled(GAP));
    }
    AccessibilityNotifyClients(AccessibleEvents.Focus, keys.IndexOf(focused));
    MarkFull();
  }

  // --- for those who do not see it -------------------------------------------

  protected override AccessibleObject CreateAccessibilityInstance() { return new Page(this); }

  class Page : ControlAccessibleObject {
    readonly PopupWindow window;
    public Page(PopupWindow window) : base(window) { this.window = window; }
    // The buttons first, as Tab goes through them.
    List<Piece> Told { get { return window.pieces.Where(p => p.IsButton).Concat(window.pieces.Where(p => !p.IsButton && p.Label != "")).ToList(); } }
    public override string Name { get { return window.notice != "" ? window.notice : "AgentCenter"; } set { } }
    public override int GetChildCount() { return Told.Count; }
    public override AccessibleObject GetChild(int i) {
      List<Piece> told = Told;
      return i >= 0 && i < told.Count ? new Part(window, this, told[i]) : null;
    }
  }
  class Part : AccessibleObject {
    readonly PopupWindow window;
    readonly Page page;
    readonly Piece piece;
    public Part(PopupWindow window, Page page, Piece piece) { this.window = window; this.page = page; this.piece = piece; }
    public override AccessibleObject Parent { get { return page; } }
    public override string Name { get { return piece.Label; } set { } }
    public override AccessibleRole Role { get { return piece.IsButton ? AccessibleRole.PushButton : AccessibleRole.StaticText; } }
    public override Rectangle Bounds { get { return window.RectangleToScreen(window.Place(piece)); } }
    public override AccessibleStates State { get { return piece.IsButton ? AccessibleStates.Focusable | (window.hasKeys && window.focused == piece.Key ? AccessibleStates.Focused : 0) : AccessibleStates.ReadOnly; } }
    public override string DefaultAction { get { return piece.IsButton ? "Press" : null; } }
    public override void DoDefaultAction() { if (piece.IsButton) window.Press(piece.Key); }
  }

  // --- the frame -------------------------------------------------------------

  protected override void WndProc(ref Message m) {
    if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero) {
      // Windows keeps its shadow, round corners, snapping and the grips at the sides; only the title bar goes.
      int top = Marshal.ReadInt32(m.LParam, 4);
      base.WndProc(ref m);
      int frame = IsZoomed(Handle) ? GetSystemMetricsForDpi(33, GetDpiForWindow(Handle)) + GetSystemMetricsForDpi(92, GetDpiForWindow(Handle)) : 0;
      Marshal.WriteInt32(m.LParam, 4, top + frame);
      return;
    }
    base.WndProc(ref m);
    if (m.Msg == WM_NCHITTEST && m.Result == (IntPtr)HTCLIENT) {
      long at = (long)m.LParam;
      Point p = PointToClient(new Point((short)(at & 0xffff), (short)(at >> 16 & 0xffff)));
      if (p.Y < Scaled(GRIP)) m.Result = (IntPtr)HTTOP; else if (p.Y < Top1 && !IsClose(p)) m.Result = (IntPtr)HTCAPTION;
    } else if (m.Msg == WM_DPICHANGED) {
      TakeDpi((int)((long)m.WParam & 0xffff));
      RECT r = (RECT)Marshal.PtrToStructure(m.LParam, typeof(RECT));
      Bounds = Rectangle.FromLTRB(r.L, r.T, r.R, r.B);
      MarkFull();
    } else if (m.Msg == WM_SETTINGCHANGE) ApplyTheme();
  }
}
