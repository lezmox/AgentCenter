// Full-screen native picture viewer for AgentCenter, compiled with the Windows C# 5 compiler.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public class Viewer : Form {
  const int MAX_FILE_BYTES = 100 * 1024 * 1024;
  const int MAX_DIMENSION = 16384;
  const long MAX_PIXELS = 64L * 1024 * 1024;
  const double MAX_ZOOM = 16.0;
  const double ZOOM_STEP = 1.25;
  const double NEAREST_ZOOM = 3.0;
  const int WM_DPICHANGED = 0x2E0;
  const int TOPMOST = 0x8;
  const int COLORONCOLOR = 3;
  const int HALFTONE = 4;
  const uint SRCCOPY = 0x00CC0020;

  static readonly Color BackCol = Color.FromArgb(0x10, 0x10, 0x10);
  static readonly Color ChromeBg = Color.FromArgb(158, 0x14, 0x14, 0x13);
  static readonly Color ChromeHoverBg = Color.FromArgb(204, 0x2A, 0x2A, 0x28);
  static readonly Color ChromeBorder = Color.FromArgb(38, 255, 255, 255);
  static readonly Color ChromeHoverBorder = Color.FromArgb(78, 255, 255, 255);
  static readonly Color GlyphCol = Color.FromArgb(238, 255, 255, 255);
  static readonly Color GlyphHoverCol = Color.White;
  static readonly Color MetaCol = Color.FromArgb(196, 255, 255, 255);
  static readonly Color SepCol = Color.FromArgb(104, 255, 255, 255);

  enum Hit { None, Background, Image, Close, Prev, Next, Pill }

  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER {
    public int biSize, biWidth, biHeight;
    public short biPlanes, biBitCount;
    public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
  }
  [DllImport("user32.dll")] static extern int GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint attach, uint attachTo, bool fAttach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr hdc, int mode);
  [DllImport("gdi32.dll")] static extern bool SetBrushOrgEx(IntPtr hdc, int x, int y, IntPtr pt);
  [DllImport("gdi32.dll")] static extern int StretchDIBits(IntPtr hdc, int xDest, int yDest, int destW, int destH, int xSrc, int ySrc, int srcW, int srcH, IntPtr bits, ref BITMAPINFOHEADER bmi, uint usage, uint rop);

  readonly string[] paths;
  readonly Rectangle targetBounds;
  int index;
  int dpi = 96;

  // Let go of while the fitted one shows: a 4K picture alone takes 32 MB.
  Bitmap fullBitmap;
  Size picture;
  Bitmap fitBitmap;
  bool loadFailed;
  double fitScale = 1.0;
  double zoom = 1.0;
  double panX;
  double panY;

  Rectangle closeRect;
  Rectangle prevRect;
  Rectangle nextRect;
  Rectangle pillRect;
  string pillName = "";
  string[] pillParts = new string[0];
  float pillNameW;
  float[] pillPartW = new float[0];

  Font pillFont;
  Font errorFont;
  SolidBrush chromeBgBrush;
  SolidBrush chromeHoverBrush;
  SolidBrush glyphBrush;
  SolidBrush metaBrush;
  SolidBrush sepBrush;
  Pen chromeBorderPen;
  Pen chromeHoverBorderPen;

  Hit hover = Hit.None;
  Hit mouseDownHit = Hit.None;
  bool mouseDown;
  bool movedPastDrag;
  bool isDragging;
  Point dragStart;
  double panStartX;
  double panStartY;

  bool hadActivation;
  bool takingForeground;
  bool isClosing;

  public Viewer(string[] paths, int index) {
    if (paths == null || paths.Length == 0) throw new ArgumentException("No pictures.");
    if (index < 0 || index >= paths.Length) throw new ArgumentOutOfRangeException("index");
    this.paths = paths;
    this.index = index;

    Open();

    FormBorderStyle = FormBorderStyle.None;
    StartPosition = FormStartPosition.Manual;
    AutoScaleMode = AutoScaleMode.None;
    ShowInTaskbar = false;
    BackColor = BackCol;
    DoubleBuffered = true;
    SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
    SetStyle(ControlStyles.StandardDoubleClick, false);

    targetBounds = Screen.FromPoint(Cursor.Position).Bounds;
    Bounds = targetBounds;
  }

  protected override CreateParams CreateParams {
    get {
      CreateParams p = base.CreateParams;
      p.ExStyle |= TOPMOST;
      return p;
    }
  }

  protected override void OnHandleCreated(EventArgs e) {
    base.OnHandleCreated(e);
    int d = GetDpiForWindow(Handle);
    dpi = d > 0 ? d : 96;
    Bounds = targetBounds;
    RebuildResources();
    RebuildFit();
    zoom = fitScale;
    ForgetFull();
    panX = 0;
    panY = 0;
    UpdateLayout();
  }

  protected override void OnShown(EventArgs e) {
    base.OnShown(e);
    TakeForeground();
  }

  protected override void OnActivated(EventArgs e) {
    base.OnActivated(e);
    hadActivation = true;
  }

  protected override void OnDeactivate(EventArgs e) {
    base.OnDeactivate(e);
    if (hadActivation && !takingForeground && !isClosing) Close();
  }

  protected override void OnFormClosing(FormClosingEventArgs e) {
    isClosing = true;
    base.OnFormClosing(e);
  }

  protected override void WndProc(ref Message m) {
    base.WndProc(ref m);
    if (m.Msg == WM_DPICHANGED) {
      int d = (int)((long)m.WParam & 0xffff);
      dpi = d > 0 ? d : 96;
      RECT r = (RECT)Marshal.PtrToStructure(m.LParam, typeof(RECT));
      Bounds = Rectangle.FromLTRB(r.L, r.T, r.R, r.B);
      bool wasFitted = IsFitted();
      RebuildResources();
      RebuildFit();
      if (wasFitted || zoom < fitScale) {
        zoom = fitScale;
        ForgetFull();
        panX = 0;
        panY = 0;
      } else {
        ClampPan();
      }
      UpdateLayout();
      Invalidate();
    }
  }

  void TakeForeground() {
    takingForeground = true;
    try {
      if (GetForegroundWindow() != Handle) {
        SetForegroundWindow(Handle);
      }
      if (GetForegroundWindow() != Handle) {
        // Background launchers cannot steal focus directly without briefly sharing input state.
        IntPtr fg = GetForegroundWindow();
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, IntPtr.Zero) : 0;
        uint myThread = GetCurrentThreadId();
        bool attached = fgThread != 0 && fgThread != myThread && AttachThreadInput(myThread, fgThread, true);
        try {
          BringWindowToTop(Handle);
          SetForegroundWindow(Handle);
        } finally {
          if (attached) AttachThreadInput(myThread, fgThread, false);
        }
      }
      Activate();
      if (GetForegroundWindow() == Handle) hadActivation = true;
    } finally {
      takingForeground = false;
    }
  }

  int Scaled(int n) { return n * dpi / 96; }
  float ScaledF(float n) { return n * dpi / 96f; }

  void DisposeResources() {
    if (pillFont != null) { pillFont.Dispose(); pillFont = null; }
    if (errorFont != null) { errorFont.Dispose(); errorFont = null; }
    if (chromeBgBrush != null) { chromeBgBrush.Dispose(); chromeBgBrush = null; }
    if (chromeHoverBrush != null) { chromeHoverBrush.Dispose(); chromeHoverBrush = null; }
    if (glyphBrush != null) { glyphBrush.Dispose(); glyphBrush = null; }
    if (metaBrush != null) { metaBrush.Dispose(); metaBrush = null; }
    if (sepBrush != null) { sepBrush.Dispose(); sepBrush = null; }
    if (chromeBorderPen != null) { chromeBorderPen.Dispose(); chromeBorderPen = null; }
    if (chromeHoverBorderPen != null) { chromeHoverBorderPen.Dispose(); chromeHoverBorderPen = null; }
  }

  void RebuildResources() {
    DisposeResources();
    // GraphicsUnit.Pixel keeps font sizing matched to GetDpiForWindow without GDI+ double-scaling.
    pillFont = new Font("Segoe UI", ScaledF(13f), FontStyle.Regular, GraphicsUnit.Pixel);
    errorFont = new Font("Segoe UI", ScaledF(15f), FontStyle.Regular, GraphicsUnit.Pixel);
    chromeBgBrush = new SolidBrush(ChromeBg);
    chromeHoverBrush = new SolidBrush(ChromeHoverBg);
    glyphBrush = new SolidBrush(GlyphCol);
    metaBrush = new SolidBrush(MetaCol);
    sepBrush = new SolidBrush(SepCol);
    chromeBorderPen = new Pen(ChromeBorder, ScaledF(1f));
    chromeHoverBorderPen = new Pen(ChromeHoverBorder, ScaledF(1f));
  }

  static Bitmap Decode(string path) {
    if (string.IsNullOrEmpty(path)) throw new FileNotFoundException("Missing picture path.");
    using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
      if (fs.Length <= 0 || fs.Length > MAX_FILE_BYTES) throw new InvalidDataException("Picture is empty or too large.");
      using (Image src = Image.FromStream(fs, false, false)) {
        int w = src.Width;
        int h = src.Height;
        if (w <= 0 || h <= 0 || w > MAX_DIMENSION || h > MAX_DIMENSION || (long)w * h > MAX_PIXELS) {
          throw new InvalidDataException("Picture dimensions exceed limits.");
        }
        RotateFlipType flip = ReadOrientation(src);
        Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppPArgb);
        try {
          using (Graphics g = Graphics.FromImage(bmp)) {
            if ((src.PixelFormat & PixelFormat.Alpha) != 0) {
              g.Clear(BackCol);
              g.CompositingMode = CompositingMode.SourceOver;
            } else {
              g.CompositingMode = CompositingMode.SourceCopy;
            }
            g.CompositingQuality = CompositingQuality.HighSpeed;
            g.InterpolationMode = InterpolationMode.NearestNeighbor;
            g.PixelOffsetMode = PixelOffsetMode.None;
            g.DrawImage(src, new Rectangle(0, 0, w, h), 0, 0, w, h, GraphicsUnit.Pixel);
          }
          if (flip != RotateFlipType.RotateNoneFlipNone) bmp.RotateFlip(flip);
          return bmp;
        } catch {
          bmp.Dispose();
          throw;
        }
      }
    }
  }

  static RotateFlipType ReadOrientation(Image img) {
    int[] ids = img.PropertyIdList;
    if (ids == null) return RotateFlipType.RotateNoneFlipNone;
    for (int i = 0; i < ids.Length; i++) {
      if (ids[i] != 0x0112) continue;
      PropertyItem prop = img.GetPropertyItem(0x0112);
      if (prop == null || prop.Value == null || prop.Value.Length < 2) return RotateFlipType.RotateNoneFlipNone;
      int o = BitConverter.ToUInt16(prop.Value, 0);
      switch (o) {
        case 2: return RotateFlipType.RotateNoneFlipX;
        case 3: return RotateFlipType.Rotate180FlipNone;
        case 4: return RotateFlipType.RotateNoneFlipY;
        case 5: return RotateFlipType.Rotate90FlipX;
        case 6: return RotateFlipType.Rotate90FlipNone;
        case 7: return RotateFlipType.Rotate270FlipX;
        case 8: return RotateFlipType.Rotate270FlipNone;
        default: return RotateFlipType.RotateNoneFlipNone;
      }
    }
    return RotateFlipType.RotateNoneFlipNone;
  }

  void Open() {
    fullBitmap = Decode(paths[index]);
    picture = fullBitmap.Size;
    Text = Path.GetFileName(paths[index]);
  }

  /** The picture in its full size again; false when its file is gone by now or has changed. */
  bool Reopen() {
    if (fullBitmap != null) return true;
    try { fullBitmap = Decode(paths[index]); } catch { return false; }
    if (fullBitmap.Size == picture) return true;
    ForgetFull();
    return false;
  }

  void ForgetFull() {
    if (fitBitmap == null || fullBitmap == null) return;
    fullBitmap.Dispose();
    fullBitmap = null;
  }

  void DisposeImages() {
    picture = Size.Empty;
    if (fitBitmap != null) { fitBitmap.Dispose(); fitBitmap = null; }
    if (fullBitmap != null) { fullBitmap.Dispose(); fullBitmap = null; }
  }

  void RebuildFit() {
    if (picture.IsEmpty) {
      fitScale = 1.0;
      return;
    }
    if (!Reopen()) return;
    if (fitBitmap != null) { fitBitmap.Dispose(); fitBitmap = null; }
    int marginX = Scaled(72), marginY = Scaled(64);
    double availW = Math.Max(1, ClientSize.Width - 2 * marginX);
    double availH = Math.Max(1, ClientSize.Height - 2 * marginY);
    fitScale = Math.Min(1.0, Math.Min(availW / fullBitmap.Width, availH / fullBitmap.Height));
    if (fitScale < 1.0 - 1e-4) {
      int fw = Math.Max(1, (int)Math.Round(fullBitmap.Width * fitScale));
      int fh = Math.Max(1, (int)Math.Round(fullBitmap.Height * fitScale));
      Bitmap scaled = new Bitmap(fw, fh, PixelFormat.Format32bppPArgb);
      try {
        using (Graphics g = Graphics.FromImage(scaled))
        using (ImageAttributes ia = new ImageAttributes()) {
          ia.SetWrapMode(WrapMode.TileFlipXY);
          g.CompositingMode = CompositingMode.SourceCopy;
          g.CompositingQuality = CompositingQuality.HighSpeed;
          g.InterpolationMode = InterpolationMode.HighQualityBilinear;
          g.PixelOffsetMode = PixelOffsetMode.HighQuality;
          g.DrawImage(fullBitmap, new Rectangle(0, 0, fw, fh), 0, 0, fullBitmap.Width, fullBitmap.Height, GraphicsUnit.Pixel, ia);
        }
        fitBitmap = scaled;
      } catch {
        scaled.Dispose();
        throw;
      }
    }
  }

  bool IsFitted() {
    return Math.Abs(zoom - fitScale) < 1e-4;
  }

  bool CanPan() {
    if (picture.IsEmpty) return false;
    return picture.Width * zoom > ClientSize.Width + 0.5 || picture.Height * zoom > ClientSize.Height + 0.5;
  }

  void ClampPan() {
    if (picture.IsEmpty) {
      panX = 0;
      panY = 0;
      return;
    }
    double maxX = Math.Max(0.0, (picture.Width * zoom - ClientSize.Width) / 2.0);
    double maxY = Math.Max(0.0, (picture.Height * zoom - ClientSize.Height) / 2.0);
    if (panX < -maxX) panX = -maxX;
    else if (panX > maxX) panX = maxX;
    if (panY < -maxY) panY = -maxY;
    else if (panY > maxY) panY = maxY;
  }

  RectangleF ImageRect() {
    if (picture.IsEmpty) return RectangleF.Empty;
    double w = picture.Width * zoom;
    double h = picture.Height * zoom;
    double x = ClientSize.Width / 2.0 + panX - w / 2.0;
    double y = ClientSize.Height / 2.0 + panY - h / 2.0;
    return new RectangleF((float)x, (float)y, (float)w, (float)h);
  }

  void Step(int delta) {
    int next = index + delta;
    if (next < 0 || next >= paths.Length) return;
    index = next;
    // Free the previous decoded picture before allocating the next to keep peak memory low.
    DisposeImages();
    loadFailed = false;
    panX = 0;
    panY = 0;
    try {
      Open();
      RebuildFit();
      zoom = fitScale;
      ForgetFull();
    } catch {
      DisposeImages();
      loadFailed = true;
      fitScale = 1.0;
      zoom = 1.0;
    }
    UpdateLayout();
    UpdateHover(PointToClient(Cursor.Position), false);
    Invalidate();
  }

  void ZoomAt(double newZoom, PointF anchor) {
    if (picture.IsEmpty) return;
    if (newZoom <= fitScale + 1e-4 || !Reopen()) {
      zoom = fitScale;
      ForgetFull();
      panX = 0;
      panY = 0;
    } else {
      if (newZoom > MAX_ZOOM) newZoom = MAX_ZOOM;
      double cx = ClientSize.Width / 2.0 + panX;
      double cy = ClientSize.Height / 2.0 + panY;
      double ix = (anchor.X - cx) / zoom;
      double iy = (anchor.Y - cy) / zoom;
      zoom = newZoom;
      panX = anchor.X - ix * zoom - ClientSize.Width / 2.0;
      panY = anchor.Y - iy * zoom - ClientSize.Height / 2.0;
      ClampPan();
    }
    UpdatePill();
    Invalidate();
  }

  void ResetZoom() {
    if (picture.IsEmpty) return;
    zoom = fitScale;
    ForgetFull();
    panX = 0;
    panY = 0;
    UpdatePill();
    Invalidate();
  }

  void UpdateLayout() {
    int w = ClientSize.Width;
    int h = ClientSize.Height;
    int pad = Scaled(20);
    int closeSize = Scaled(40);
    int navSize = Scaled(44);
    closeRect = new Rectangle(w - pad - closeSize, pad, closeSize, closeSize);
    prevRect = index > 0 ? new Rectangle(pad, (h - navSize) / 2, navSize, navSize) : Rectangle.Empty;
    nextRect = index < paths.Length - 1 ? new Rectangle(w - pad - navSize, (h - navSize) / 2, navSize, navSize) : Rectangle.Empty;
    UpdatePill();
  }

  void UpdatePill() {
    if (pillFont == null) return;
    pillName = Path.GetFileName(paths[index]);
    if (string.IsNullOrEmpty(pillName)) pillName = paths[index];

    int count = (!picture.IsEmpty ? 2 : 0) + (paths.Length > 1 ? 1 : 0);
    pillParts = new string[count];
    pillPartW = new float[count];
    int k = 0;
    if (!picture.IsEmpty) {
      pillParts[k++] = picture.Width + " \u00D7 " + picture.Height;
      pillParts[k++] = (int)Math.Round(zoom * 100.0) + "%";
    }
    if (paths.Length > 1) {
      pillParts[k++] = (index + 1) + " / " + paths.Length;
    }

    int padX = Scaled(16);
    int pillH = Scaled(34);
    int maxW = Math.Max(Scaled(120), ClientSize.Width - Scaled(140));
    float sepGap = ScaledF(18f);
    float metaTotal = 0f;

    using (Graphics g = CreateGraphics())
    using (StringFormat sf = MakeStringFormat(false)) {
      g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
      SizeF ns = g.MeasureString(pillName, pillFont, 4096, sf);
      for (int i = 0; i < pillParts.Length; i++) {
        pillPartW[i] = g.MeasureString(pillParts[i], pillFont, 4096, sf).Width;
        metaTotal += sepGap + pillPartW[i];
      }
      float maxNameW = Math.Max(ScaledF(40f), maxW - 2 * padX - metaTotal);
      pillNameW = Math.Min(ns.Width, maxNameW);
    }

    int pillW = Math.Min(maxW, (int)Math.Ceiling(pillNameW + metaTotal) + 2 * padX);
    pillRect = new Rectangle((ClientSize.Width - pillW) / 2, ClientSize.Height - Scaled(20) - pillH, pillW, pillH);
  }

  static StringFormat MakeStringFormat(bool ellipsis) {
    StringFormat sf = new StringFormat(StringFormat.GenericTypographic);
    sf.FormatFlags |= StringFormatFlags.NoWrap | StringFormatFlags.MeasureTrailingSpaces;
    sf.HotkeyPrefix = HotkeyPrefix.None;
    sf.LineAlignment = StringAlignment.Center;
    sf.Trimming = ellipsis ? StringTrimming.EllipsisCharacter : StringTrimming.None;
    return sf;
  }

  static bool HitCircle(Rectangle r, Point p) {
    if (r.IsEmpty) return false;
    double cx = r.X + r.Width / 2.0;
    double cy = r.Y + r.Height / 2.0;
    double rad = r.Width / 2.0;
    double dx = p.X - cx;
    double dy = p.Y - cy;
    return dx * dx + dy * dy <= rad * rad;
  }

  Hit HitTest(Point p) {
    if (HitCircle(closeRect, p)) return Hit.Close;
    if (HitCircle(prevRect, p)) return Hit.Prev;
    if (HitCircle(nextRect, p)) return Hit.Next;
    if (!pillRect.IsEmpty && pillRect.Contains(p)) return Hit.Pill;
    if (!picture.IsEmpty && ImageRect().Contains(p)) return Hit.Image;
    return Hit.Background;
  }

  Rectangle RectForButton(Hit h) {
    if (h == Hit.Close) return closeRect;
    if (h == Hit.Prev) return prevRect;
    if (h == Hit.Next) return nextRect;
    return Rectangle.Empty;
  }

  static bool IsButton(Hit h) {
    return h == Hit.Close || h == Hit.Prev || h == Hit.Next;
  }

  void UpdateHover(Point p, bool repaint) {
    Hit next = HitTest(p);
    Cursor want = isDragging ? Cursors.SizeAll : (IsButton(next) ? Cursors.Hand : Cursors.Default);
    if (Cursor != want) Cursor = want;
    if (next == hover) return;
    Hit prev = hover;
    hover = next;
    if (!repaint) return;
    if (IsButton(prev)) {
      Rectangle r = RectForButton(prev);
      r.Inflate(3, 3);
      Invalidate(r);
    }
    if (IsButton(next)) {
      Rectangle r = RectForButton(next);
      r.Inflate(3, 3);
      Invalidate(r);
    }
  }

  protected override bool ProcessCmdKey(ref Message msg, Keys keyData) {
    Keys code = keyData & Keys.KeyCode;
    bool alt = (keyData & Keys.Alt) != 0;
    if (code == Keys.Escape || code == Keys.Space) {
      Close();
      return true;
    }
    if (!alt) {
      if (code == Keys.Left) { Step(-1); return true; }
      if (code == Keys.Right) { Step(1); return true; }
      if (code == Keys.Add || code == Keys.Oemplus) {
        ZoomAt(zoom * ZOOM_STEP, new PointF(ClientSize.Width / 2f, ClientSize.Height / 2f));
        return true;
      }
      if (code == Keys.Subtract || code == Keys.OemMinus) {
        ZoomAt(zoom / ZOOM_STEP, new PointF(ClientSize.Width / 2f, ClientSize.Height / 2f));
        return true;
      }
      if (code == Keys.D0 || code == Keys.NumPad0) {
        ResetZoom();
        return true;
      }
    }
    return base.ProcessCmdKey(ref msg, keyData);
  }

  protected override void OnMouseWheel(MouseEventArgs e) {
    base.OnMouseWheel(e);
    if (picture.IsEmpty || e.Delta == 0) return;
    double factor = Math.Pow(ZOOM_STEP, e.Delta / 120.0);
    ZoomAt(zoom * factor, e.Location);
  }

  protected override void OnMouseDown(MouseEventArgs e) {
    base.OnMouseDown(e);
    if (e.Button != MouseButtons.Left) return;
    mouseDown = true;
    movedPastDrag = false;
    isDragging = false;
    dragStart = e.Location;
    panStartX = panX;
    panStartY = panY;
    mouseDownHit = HitTest(e.Location);
  }

  protected override void OnMouseMove(MouseEventArgs e) {
    base.OnMouseMove(e);
    if (mouseDown) {
      int thresh = Math.Max(4, Scaled(4));
      if (!movedPastDrag && (Math.Abs(e.X - dragStart.X) >= thresh || Math.Abs(e.Y - dragStart.Y) >= thresh)) {
        movedPastDrag = true;
        if (mouseDownHit == Hit.Image && CanPan()) {
          isDragging = true;
          Cursor = Cursors.SizeAll;
        }
      }
      if (isDragging) {
        panX = panStartX + (e.X - dragStart.X);
        panY = panStartY + (e.Y - dragStart.Y);
        ClampPan();
        Invalidate();
        return;
      }
    }
    UpdateHover(e.Location, true);
  }

  protected override void OnMouseUp(MouseEventArgs e) {
    base.OnMouseUp(e);
    if (e.Button != MouseButtons.Left || !mouseDown) return;
    bool dragged = movedPastDrag;
    Hit downHit = mouseDownHit;
    mouseDown = false;
    movedPastDrag = false;
    isDragging = false;
    UpdateHover(e.Location, true);
    if (dragged) return;

    Hit upHit = HitTest(e.Location);
    if (upHit == Hit.Close && downHit == Hit.Close) {
      Close();
    } else if (upHit == Hit.Prev && downHit == Hit.Prev) {
      Step(-1);
    } else if (upHit == Hit.Next && downHit == Hit.Next) {
      Step(1);
    } else if (upHit == Hit.Image && downHit == Hit.Image) {
      if (IsFitted()) {
        if (fitScale < 1.0 - 1e-4) ZoomAt(1.0, e.Location);
      } else {
        ResetZoom();
      }
    } else if (upHit == Hit.Background && downHit == Hit.Background) {
      Close();
    }
  }

  protected override void OnMouseCaptureChanged(EventArgs e) {
    base.OnMouseCaptureChanged(e);
    mouseDown = false;
    movedPastDrag = false;
    isDragging = false;
  }

  protected override void OnMouseLeave(EventArgs e) {
    base.OnMouseLeave(e);
    if (!isDragging && IsButton(hover)) {
      Rectangle r = RectForButton(hover);
      hover = Hit.None;
      r.Inflate(3, 3);
      Invalidate(r);
    } else {
      hover = Hit.None;
    }
  }

  protected override void OnPaint(PaintEventArgs e) {
    Graphics g = e.Graphics;
    g.Clear(BackCol);

    if (!picture.IsEmpty) {
      DrawPicture(g);
    } else if (loadFailed) {
      DrawError(g);
    }

    g.SmoothingMode = SmoothingMode.AntiAlias;
    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
    g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;

    DrawCircleButton(g, closeRect, hover == Hit.Close, 0);
    if (!prevRect.IsEmpty) DrawCircleButton(g, prevRect, hover == Hit.Prev, -1);
    if (!nextRect.IsEmpty) DrawCircleButton(g, nextRect, hover == Hit.Next, 1);
    DrawPill(g);
  }

  void DrawPicture(Graphics g) {
    g.SmoothingMode = SmoothingMode.None;
    g.CompositingQuality = CompositingQuality.HighSpeed;
    if (IsFitted()) {
      Bitmap bmp = fitBitmap != null ? fitBitmap : fullBitmap;
      int x = (ClientSize.Width - bmp.Width) / 2;
      int y = (ClientSize.Height - bmp.Height) / 2;
      g.InterpolationMode = InterpolationMode.NearestNeighbor;
      g.PixelOffsetMode = PixelOffsetMode.None;
      g.DrawImage(bmp, new Rectangle(x, y, bmp.Width, bmp.Height), 0, 0, bmp.Width, bmp.Height, GraphicsUnit.Pixel);
      return;
    }

    RectangleF dst = ImageRect();
    double visL = Math.Max(0.0, dst.Left);
    double visT = Math.Max(0.0, dst.Top);
    double visR = Math.Min(ClientSize.Width, dst.Right);
    double visB = Math.Min(ClientSize.Height, dst.Bottom);
    if (visR <= visL || visB <= visT) return;

    int sL = Math.Max(0, (int)Math.Floor((visL - dst.Left) / zoom));
    int sT = Math.Max(0, (int)Math.Floor((visT - dst.Top) / zoom));
    int sR = Math.Min(fullBitmap.Width, (int)Math.Ceiling((visR - dst.Left) / zoom));
    int sB = Math.Min(fullBitmap.Height, (int)Math.Ceiling((visB - dst.Top) / zoom));
    int sW = sR - sL;
    int sH = sB - sT;
    if (sW <= 0 || sH <= 0) return;

    int dL = (int)Math.Round(dst.Left + sL * zoom);
    int dT = (int)Math.Round(dst.Top + sT * zoom);
    int dW = (int)Math.Round(dst.Left + sR * zoom) - dL;
    int dH = (int)Math.Round(dst.Top + sB * zoom) - dT;
    if (dW <= 0 || dH <= 0) return;

    // GDI32 StretchDIBits keeps zoomed panning >100 fps where GDI+ bilinear drops to ~5 fps.
    BitmapData bd = fullBitmap.LockBits(new Rectangle(0, 0, fullBitmap.Width, fullBitmap.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
    try {
      BITMAPINFOHEADER bmi = new BITMAPINFOHEADER();
      bmi.biSize = Marshal.SizeOf(typeof(BITMAPINFOHEADER));
      bmi.biWidth = fullBitmap.Width;
      bmi.biHeight = -fullBitmap.Height;
      bmi.biPlanes = 1;
      bmi.biBitCount = 32;
      IntPtr hdc = g.GetHdc();
      try {
        bool fast = zoom >= NEAREST_ZOOM || Math.Abs(zoom - 1.0) < 1e-4;
        SetStretchBltMode(hdc, fast ? COLORONCOLOR : HALFTONE);
        if (!fast) SetBrushOrgEx(hdc, 0, 0, IntPtr.Zero);
        StretchDIBits(hdc, dL, dT, dW, dH, sL, fullBitmap.Height - sB, sW, sH, bd.Scan0, ref bmi, 0, SRCCOPY);
      } finally {
        g.ReleaseHdc(hdc);
      }
    } finally {
      fullBitmap.UnlockBits(bd);
    }
  }

  void DrawError(Graphics g) {
    g.SmoothingMode = SmoothingMode.AntiAlias;
    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
    g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;

    string name = Path.GetFileName(paths[index]);
    if (string.IsNullOrEmpty(name)) name = paths[index];
    float iconSize = ScaledF(22f);
    float gap = ScaledF(10f);
    float padX = ScaledF(20f);
    float padY = ScaledF(14f);
    float maxTextW = Math.Max(ScaledF(120f), ClientSize.Width - Scaled(160));

    using (StringFormat sf = MakeStringFormat(true)) {
      SizeF ts = g.MeasureString(name, errorFont, (int)maxTextW, sf);
      float textW = Math.Min(ts.Width, maxTextW);
      float boxW = padX * 2 + iconSize + gap + textW;
      float boxH = padY * 2 + Math.Max(iconSize, ts.Height);
      float bx = (ClientSize.Width - boxW) / 2f;
      float by = (ClientSize.Height - boxH) / 2f;

      using (GraphicsPath card = MakeRoundedRect(new RectangleF(bx, by, boxW, boxH), ScaledF(12f))) {
        g.FillPath(chromeBgBrush, card);
        g.DrawPath(chromeBorderPen, card);
      }

      float ix = bx + padX;
      float iy = by + (boxH - iconSize) / 2f;
      DrawWarningIcon(g, ix, iy, iconSize);

      RectangleF tr = new RectangleF(ix + iconSize + gap, by, textW + 2f, boxH);
      g.DrawString(name, errorFont, glyphBrush, tr, sf);
    }
  }

  void DrawWarningIcon(Graphics g, float x, float y, float size) {
    PointF top = new PointF(x + size * 0.5f, y + size * 0.1f);
    PointF br = new PointF(x + size * 0.94f, y + size * 0.88f);
    PointF bl = new PointF(x + size * 0.06f, y + size * 0.88f);
    using (Pen pen = new Pen(GlyphCol, ScaledF(1.6f)))
    using (GraphicsPath tri = new GraphicsPath()) {
      pen.StartCap = LineCap.Round;
      pen.EndCap = LineCap.Round;
      pen.LineJoin = LineJoin.Round;
      tri.AddPolygon(new PointF[] { top, br, bl });
      g.DrawPath(pen, tri);
      g.DrawLine(pen, x + size * 0.5f, y + size * 0.38f, x + size * 0.5f, y + size * 0.62f);
    }
    float dot = ScaledF(2.1f);
    g.FillEllipse(glyphBrush, x + size * 0.5f - dot / 2f, y + size * 0.72f - dot / 2f, dot, dot);
  }

  void DrawCircleButton(Graphics g, Rectangle r, bool hovered, int kind) {
    RectangleF rf = new RectangleF(r.X + 0.5f, r.Y + 0.5f, r.Width - 1f, r.Height - 1f);
    g.FillEllipse(hovered ? chromeHoverBrush : chromeBgBrush, rf);
    g.DrawEllipse(hovered ? chromeHoverBorderPen : chromeBorderPen, rf);

    float cx = r.X + r.Width / 2f;
    float cy = r.Y + r.Height / 2f;
    using (Pen pen = new Pen(hovered ? GlyphHoverCol : GlyphCol, ScaledF(1.6f))) {
      pen.StartCap = LineCap.Round;
      pen.EndCap = LineCap.Round;
      pen.LineJoin = LineJoin.Round;
      if (kind == 0) {
        float d = ScaledF(5.5f);
        g.DrawLine(pen, cx - d, cy - d, cx + d, cy + d);
        g.DrawLine(pen, cx + d, cy - d, cx - d, cy + d);
      } else {
        float dx = ScaledF(3.5f);
        float dy = ScaledF(7f);
        float shift = kind < 0 ? -ScaledF(1f) : ScaledF(1f);
        PointF[] pts = kind < 0
          ? new PointF[] { new PointF(cx + dx + shift, cy - dy), new PointF(cx - dx + shift, cy), new PointF(cx + dx + shift, cy + dy) }
          : new PointF[] { new PointF(cx - dx + shift, cy - dy), new PointF(cx + dx + shift, cy), new PointF(cx - dx + shift, cy + dy) };
        g.DrawLines(pen, pts);
      }
    }
  }

  void DrawPill(Graphics g) {
    if (pillRect.IsEmpty || pillFont == null) return;
    RectangleF rf = new RectangleF(pillRect.X + 0.5f, pillRect.Y + 0.5f, pillRect.Width - 1f, pillRect.Height - 1f);
    using (GraphicsPath path = MakeRoundedRect(rf, rf.Height / 2f)) {
      g.FillPath(chromeBgBrush, path);
      g.DrawPath(chromeBorderPen, path);
    }

    float x = pillRect.X + ScaledF(16f);
    float sepGap = ScaledF(18f);
    float dotS = ScaledF(2.5f);
    float midY = pillRect.Y + pillRect.Height / 2f;
    using (StringFormat sfName = MakeStringFormat(true))
    using (StringFormat sfMeta = MakeStringFormat(false)) {
      RectangleF nr = new RectangleF(x, pillRect.Y, pillNameW + 2f, pillRect.Height);
      g.DrawString(pillName, pillFont, glyphBrush, nr, sfName);
      x += pillNameW;
      for (int i = 0; i < pillParts.Length; i++) {
        g.FillEllipse(sepBrush, x + sepGap / 2f - dotS / 2f, midY - dotS / 2f, dotS, dotS);
        x += sepGap;
        RectangleF mr = new RectangleF(x, pillRect.Y, pillPartW[i] + 4f, pillRect.Height);
        g.DrawString(pillParts[i], pillFont, metaBrush, mr, sfMeta);
        x += pillPartW[i];
      }
    }
  }

  static GraphicsPath MakeRoundedRect(RectangleF r, float radius) {
    float d = Math.Min(radius * 2f, Math.Min(r.Width, r.Height));
    GraphicsPath p = new GraphicsPath();
    p.AddArc(r.X, r.Y, d, d, 180, 90);
    p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
    p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
    p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
    p.CloseFigure();
    return p;
  }

  protected override void Dispose(bool disposing) {
    if (disposing) {
      DisposeImages();
      DisposeResources();
    }
    base.Dispose(disposing);
  }
}
