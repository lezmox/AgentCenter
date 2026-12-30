// Paints the plugin's own drawings: the part of SVG and CSS that src/*.ts writes, no more. Shapes, paths, text, one
// picture in round corners; classes, and keyframes for opacity, transform, width and stroke-dashoffset.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Text.RegularExpressions;
using System.Xml;

public class Svg : IDisposable {
  class Props : Dictionary<string, string> { }
  class Frame { public float At; public Props Props; }
  enum Kind { Skip, Svg, Group, Rect, Circle, Ellipse, Path, Text, Image }
  enum Ease { Cubic, Linear, Steps }
  /** One movement, a function of a transform each: moved, then turned, then scaled. */
  struct Move {
    public float X, Y, Turn, ScaleX, ScaleY;
    public static readonly Move None = new Move { ScaleX = 1, ScaleY = 1 };
    public static Move Between(Move a, Move b, float u) {
      return new Move { X = a.X + (b.X - a.X) * u, Y = a.Y + (b.Y - a.Y) * u, Turn = a.Turn + (b.Turn - a.Turn) * u, ScaleX = a.ScaleX + (b.ScaleX - a.ScaleX) * u, ScaleY = a.ScaleY + (b.ScaleY - a.ScaleY) * u };
    }
    public bool Same(Move o) { return X == o.X && Y == o.Y && Turn == o.Turn && ScaleX == o.ScaleX && ScaleY == o.ScaleY; }
  }
  struct FloatStop { public float At, Value; }
  struct MoveStop { public float At; public Move Value; }
  class Animation {
    public float Lasts, Delay;
    public bool IsEndless;
    public Ease Ease;
    public int Steps;
    public float X1 = .25f, Y1 = .1f, X2 = .25f, Y2 = 1;
    public FloatStop[] Opacity, Dash, Width;
    public MoveStop[] Move;
  }
  class Node {
    public Kind Kind;
    public string Tag, Text = "", PathData, ClipId;
    public Props Own = new Props();
    public Node Parent;
    public List<Node> Kids = new List<Node>();
    public Animation Moves;
    // Pre-order DFS rank and subtree max rank, used to split the static backdrop from moving nodes.
    public int Rank, MaxRank;
    // Static style and geometry parsed once during reading.
    public bool HasFill, HasStroke, RoundCap, RoundJoin, HasMatrix, HasOrigin, OriginFillBox, HasOriginPoint, HasBounds, IsStaticTree, HasSubBounds;
    public Color Fill, Stroke;
    public float FillOpacity = 1, StrokeWidth = 1, DashArray;
    public float BaseOpacity = 1, BaseDash, BaseWidth;
    public Move? BaseMove;
    public float X, Y, W, H, Rx;
    public float Tx, Ty, Sx = 1, Sy = 1;
    public float OriginX, OriginY;
    public PointF OriginPoint;
    public RectangleF RawBounds, SubBounds;
    public Font Font;
    public int Anchor; // 0 start, 1 middle, 2 end
    // What the animation makes of it at the moment.
    public float Opacity = 1, Width = -1, Dash;
    public Move? Now;
    public GraphicsPath Path;
    public Node ClipShape;
    public Bitmap Picture;
  }

  static readonly HashSet<string> INHERITED = new HashSet<string> { "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "stroke-dashoffset", "fill-opacity", "font-size", "font-weight", "font-family", "text-anchor" };
  static readonly CultureInfo PLAIN = CultureInfo.InvariantCulture;
  static readonly List<RectangleF> NONE = new List<RectangleF>(0);
  // Drawings are read on one thread and painted on another.
  [ThreadStatic] static Dictionary<string, float> known;
  static Dictionary<string, float> numbers { get { return known ?? (known = new Dictionary<string, float>()); } }
  [ThreadStatic] static SolidBrush brush1, brush2;
  [ThreadStatic] static Pen strokePen;
  static SolidBrush Brush1(Color c) {
    if (brush1 == null) return brush1 = new SolidBrush(c);
    brush1.Color = c;
    return brush1;
  }
  static SolidBrush Brush2(Color c) {
    if (brush2 == null) return brush2 = new SolidBrush(c);
    brush2.Color = c;
    return brush2;
  }
  static readonly Dictionary<string, Font> fonts = new Dictionary<string, Font>();
  static readonly StringFormat TIGHT = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.MeasureTrailingSpaces | StringFormatFlags.NoWrap | StringFormatFlags.NoClip };

  static readonly Graphics RULER = Ruler();
  static Graphics Ruler() {
    Graphics g = Graphics.FromImage(new Bitmap(1, 1));
    g.TextRenderingHint = TextRenderingHint.AntiAlias;
    return g;
  }

  public readonly float Width, Height;
  public bool HasMotion { get { return moving.Count > 0; } }
  readonly Node root;
  readonly List<Node> moving = new List<Node>();
  readonly List<RectangleF> changed = new List<RectangleF>();
  readonly float[] nextOp, nextDash, nextW;
  readonly Move?[] nextMove;
  readonly bool[] dirtyNode;
  long born;
  // Rank of the first still-active animated node: everything before it can live in one cached backdrop bitmap.
  int activeCut, totalNodes;
  Bitmap backdrop;
  int backW, backH, backCut;
  float backScale;
  Color backColor;

  // --- reading ---------------------------------------------------------------

  public Svg(string source, float width, float height, bool isCalm) {
    Width = width;
    Height = height;
    List<string> css = new List<string>();
    using (XmlReader xml = XmlReader.Create(new StringReader(source), new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null })) {
      Stack<Node> open = new Stack<Node>();
      while (xml.Read()) {
        if (xml.NodeType == XmlNodeType.Element) {
          Node n = new Node { Tag = xml.LocalName, Kind = KindOf(xml.LocalName) };
          bool isEmpty = xml.IsEmptyElement;
          while (xml.MoveToNextAttribute()) n.Own[xml.LocalName] = xml.Value;
          if (open.Count > 0) { n.Parent = open.Peek(); open.Peek().Kids.Add(n); } else root = n;
          if (!isEmpty) open.Push(n);
        } else if (xml.NodeType == XmlNodeType.Text || xml.NodeType == XmlNodeType.CDATA) {
          if (open.Peek().Tag == "style") css.Add(xml.Value); else open.Peek().Text += xml.Value;
        } else if (xml.NodeType == XmlNodeType.EndElement) open.Pop();
      }
    }
    Dictionary<string, List<Frame>> frames = new Dictionary<string, List<Frame>>();
    List<KeyValuePair<string, Props>> inOrder = new List<KeyValuePair<string, Props>>();
    foreach (string s in css) ReadCss(s, inOrder, frames, isCalm);
    Dictionary<string, Node> clips = new Dictionary<string, Node>();
    List<Node> images = new List<Node>();
    Dress(root, new Props(), inOrder, frames, clips, images);
    foreach (Node img in images) {
      Node clip;
      if (img.ClipId != null && clips.TryGetValue(img.ClipId, out clip) && clip.Kids.Count > 0) img.ClipShape = clip.Kids[0];
    }
    if (moving.Count > 0) {
      nextOp = new float[moving.Count];
      nextDash = new float[moving.Count];
      nextW = new float[moving.Count];
      nextMove = new Move?[moving.Count];
      dirtyNode = new bool[moving.Count];
      activeCut = moving[0].Rank;
    } else activeCut = totalNodes;
  }

  static Kind KindOf(string tag) {
    switch (tag) {
      case "svg": return Kind.Svg;
      case "g": return Kind.Group;
      case "rect": return Kind.Rect;
      case "circle": return Kind.Circle;
      case "ellipse": return Kind.Ellipse;
      case "path": return Kind.Path;
      case "text": return Kind.Text;
      case "image": return Kind.Image;
      default: return Kind.Skip;
    }
  }

  static Props Declarations(string text) {
    Props all = new Props();
    foreach (string one in text.Split(';')) {
      int i = one.IndexOf(':');
      if (i > 0) all[one.Substring(0, i).Trim()] = one.Substring(i + 1).Replace("!important", "").Trim();
    }
    return all;
  }

  static void ReadCss(string s, List<KeyValuePair<string, Props>> rules, Dictionary<string, List<Frame>> frames, bool isCalm) {
    int i = 0;
    while (true) {
      int open = s.IndexOf('{', i);
      if (open < 0) return;
      string head = s.Substring(i, open - i).Trim();
      int close = open + 1;
      for (int depth = 1; depth > 0 && close < s.Length; close++) depth += s[close] == '{' ? 1 : s[close] == '}' ? -1 : 0;
      string body = s.Substring(open + 1, close - open - 2);
      i = close;
      if (head.StartsWith("@media")) {
        if (isCalm) ReadCss(body, rules, frames, isCalm);
      } else if (head.StartsWith("@keyframes")) {
        List<KeyValuePair<string, Props>> steps = new List<KeyValuePair<string, Props>>();
        ReadCss(body, steps, frames, isCalm);
        List<Frame> list = new List<Frame>();
        foreach (KeyValuePair<string, Props> step in steps) list.Add(new Frame { At = step.Key == "from" ? 0 : step.Key == "to" ? 1 : Number(step.Key) / 100, Props = step.Value });
        list.Sort((a, b) => a.At.CompareTo(b.At));
        frames[head.Substring(10).Trim()] = list;
      } else {
        Props all = Declarations(body);
        foreach (string selector in head.Split(',')) rules.Add(new KeyValuePair<string, Props>(selector.Trim(), all));
      }
    }
  }

  static void Take(Props into, Props from) {
    // The shorthand sets back what single words said before it.
    if (from.ContainsKey("animation")) { into.Remove("animation-name"); into.Remove("animation-delay"); }
    foreach (KeyValuePair<string, string> p in from) into[p.Key] = p.Value;
  }

  bool Dress(Node n, Props above, List<KeyValuePair<string, Props>> rules, Dictionary<string, List<Frame>> frames, Dictionary<string, Node> clips, List<Node> images) {
    n.Rank = totalNodes++;
    Props all = new Props();
    foreach (KeyValuePair<string, string> p in above) if (INHERITED.Contains(p.Key)) all[p.Key] = p.Value;
    // A transform written as an attribute is a list, one written as a style a single movement.
    foreach (KeyValuePair<string, string> p in n.Own) if (p.Key != "style" && p.Key != "class") all[p.Key == "transform" ? "matrix" : p.Key] = p.Value;
    string names;
    if (!n.Own.TryGetValue("class", out names)) names = "";
    string[] classes = names.Split(' ');
    foreach (KeyValuePair<string, Props> rule in rules) if (rule.Key == "*" || rule.Key[0] == '.' && Array.IndexOf(classes, rule.Key.Substring(1)) >= 0) Take(all, rule.Value);
    if (n.Own.ContainsKey("style")) Take(all, Declarations(n.Own["style"]));
    n.Own = null;

    n.BaseOpacity = n.Opacity = Get(all, "opacity", 1);
    n.BaseDash = n.Dash = Get(all, "stroke-dashoffset", 0);
    n.BaseWidth = Get(all, "width", 0);
    if (all.ContainsKey("transform")) n.BaseMove = n.Now = MoveOf(all["transform"], all);
    if (all.ContainsKey("matrix")) ParseMatrix(all["matrix"], n);
    ParseStyle(all, n);
    ParseGeometry(all, n);
    if (all.ContainsKey("animation") && all["animation"] != "none") Animate(n, all, frames);
    if (n.Tag == "clipPath") clips[all["id"]] = n;
    if (n.Kind == Kind.Image) {
      string data = all["href"];
      n.ClipId = Word(all, "clip-path", "").Replace("url(#", "").TrimEnd(')');
      images.Add(n);
      // GDI+ reads from the stream for as long as the picture lives.
      try { n.Picture = new Bitmap(new MemoryStream(Convert.FromBase64String(data.Substring(data.IndexOf(',') + 1)))); } catch (ArgumentException) { }
    }

    bool still = n.Moves == null;
    foreach (Node kid in n.Kids) still &= Dress(kid, all, rules, frames, clips, images);
    n.MaxRank = totalNodes - 1;
    return n.IsStaticTree = still;
  }

  static void ParseMatrix(string s, Node n) {
    float tx = 0, ty = 0, sx = 1, sy = 1;
    foreach (Match f in Regex.Matches(s, @"(\w+)\(([^)]*)\)")) {
      string[] p = f.Groups[2].Value.Split(new[] { ' ', ',' }, StringSplitOptions.RemoveEmptyEntries);
      float x = Number(p[0]), y = p.Length > 1 ? Number(p[1]) : 0;
      if (f.Groups[1].Value == "translate") { tx += x * sx; ty += y * sy; }
      else if (f.Groups[1].Value == "scale") { sx *= x; sy *= p.Length > 1 ? y : x; }
    }
    n.HasMatrix = true;
    n.Tx = tx; n.Ty = ty; n.Sx = sx; n.Sy = sy;
  }

  static void ParseStyle(Props all, Node n) {
    string fill = Word(all, "fill", "#000");
    if (fill != "none") { n.HasFill = true; n.Fill = ColorOf(fill); }
    n.FillOpacity = Get(all, "fill-opacity", 1);
    string stroke = Word(all, "stroke", "none");
    n.StrokeWidth = Get(all, "stroke-width", 1);
    if (stroke != "none" && n.StrokeWidth > 0) {
      n.HasStroke = true;
      n.Stroke = ColorOf(stroke);
      n.RoundCap = Word(all, "stroke-linecap", "") == "round";
      n.RoundJoin = Word(all, "stroke-linejoin", "") == "round";
      n.DashArray = Get(all, "stroke-dasharray", 0);
    }
    string origin = Word(all, "transform-origin", "");
    if (origin != "") {
      string[] p = origin.Split(' ');
      n.HasOrigin = true;
      n.OriginX = Number(p[0]);
      n.OriginY = Number(p[1]);
      n.OriginFillBox = Word(all, "transform-box", "") == "fill-box";
    }
  }

  static void ParseGeometry(Props all, Node n) {
    switch (n.Kind) {
      case Kind.Rect:
        n.X = Get(all, "x", 0); n.Y = Get(all, "y", 0); n.W = n.BaseWidth; n.H = Get(all, "height", 0); n.Rx = Get(all, "rx", 0);
        break;
      case Kind.Circle:
        n.X = Get(all, "cx", 0); n.Y = Get(all, "cy", 0); n.W = n.H = Get(all, "r", 0);
        break;
      case Kind.Ellipse:
        n.X = Get(all, "cx", 0); n.Y = Get(all, "cy", 0); n.W = Get(all, "rx", 0); n.H = Get(all, "ry", 0);
        break;
      case Kind.Path:
        n.PathData = Word(all, "d", "");
        break;
      case Kind.Text:
        n.X = Get(all, "x", 0); n.Y = Get(all, "y", 0);
        n.Font = FontOf(Get(all, "font-size", 12.5f), (int)Get(all, "font-weight", 400), Word(all, "font-family", "") == "monospace");
        string anchor = Word(all, "text-anchor", "");
        n.Anchor = anchor == "end" ? 2 : anchor == "middle" ? 1 : 0;
        break;
      case Kind.Svg:
      case Kind.Image:
        n.X = Get(all, "x", 0); n.Y = Get(all, "y", 0); n.W = n.BaseWidth; n.H = Get(all, "height", 0);
        break;
    }
  }

  void Animate(Node n, Props all, Dictionary<string, List<Frame>> frames) {
    Animation a = new Animation();
    string name = "", delay, timing = "ease";
    bool hasTime = false;
    foreach (Match word in Regex.Matches(all["animation"], @"[^\s(]+(\([^)]*\))?")) {
      string w = word.Value;
      if (Regex.IsMatch(w, @"^-?[\d.]+m?s$")) {
        if (hasTime) a.Delay = Seconds(w); else a.Lasts = Seconds(w);
        hasTime = true;
      } else if (w == "infinite") a.IsEndless = true;
      else if (w == "linear" || w.StartsWith("steps") || w.StartsWith("cubic")) timing = w;
      else name = w;
    }
    if (all.ContainsKey("animation-name")) name = all["animation-name"];
    if (all.TryGetValue("animation-delay", out delay)) a.Delay = Seconds(delay);
    List<Frame> list;
    if (a.Lasts <= 0 || !frames.TryGetValue(name, out list)) return;
    if (timing == "linear") a.Ease = Ease.Linear;
    else if (timing.StartsWith("steps")) { a.Ease = Ease.Steps; a.Steps = Math.Max(1, (int)Number(timing)); }
    else {
      a.Ease = Ease.Cubic;
      if (timing.StartsWith("cubic")) {
        string[] p = timing.Substring(13).TrimEnd(')').Split(',');
        a.X1 = Number(p[0]); a.Y1 = Number(p[1]); a.X2 = Number(p[2]); a.Y2 = Number(p[3]);
      }
    }
    a.Opacity = FloatTrack(list, "opacity", n.BaseOpacity, all);
    a.Dash = FloatTrack(list, "stroke-dashoffset", n.BaseDash, all);
    a.Width = FloatTrack(list, "width", n.BaseWidth, all);
    a.Move = MoveTrack(list, n.BaseMove ?? Move.None, all);
    n.Moves = a;
    moving.Add(n);
  }

  static FloatStop[] FloatTrack(List<Frame> frames, string prop, float own, Props all) {
    List<FloatStop> stops = null;
    foreach (Frame f in frames) {
      string raw;
      if (!f.Props.TryGetValue(prop, out raw)) continue;
      if (stops == null) stops = new List<FloatStop>();
      float val = Value(raw, all);
      if (stops.Count > 0 && stops[stops.Count - 1].At == f.At) stops[stops.Count - 1] = new FloatStop { At = f.At, Value = val };
      else stops.Add(new FloatStop { At = f.At, Value = val });
    }
    if (stops == null) return null;
    if (stops[0].At > 0) stops.Insert(0, new FloatStop { At = 0, Value = own });
    if (stops[stops.Count - 1].At < 1) stops.Add(new FloatStop { At = 1, Value = own });
    return stops.ToArray();
  }

  static MoveStop[] MoveTrack(List<Frame> frames, Move own, Props all) {
    List<MoveStop> stops = null;
    foreach (Frame f in frames) {
      string raw;
      if (!f.Props.TryGetValue("transform", out raw)) continue;
      if (stops == null) stops = new List<MoveStop>();
      Move val = MoveOf(raw, all);
      if (stops.Count > 0 && stops[stops.Count - 1].At == f.At) stops[stops.Count - 1] = new MoveStop { At = f.At, Value = val };
      else stops.Add(new MoveStop { At = f.At, Value = val });
    }
    if (stops == null) return null;
    if (stops[0].At > 0) stops.Insert(0, new MoveStop { At = 0, Value = own });
    if (stops[stops.Count - 1].At < 1) stops.Add(new MoveStop { At = 1, Value = own });
    return stops.ToArray();
  }

  static float Number(string s) {
    float n;
    if (numbers.TryGetValue(s, out n)) return n;
    Match m = Regex.Match(s, @"-?(\d+\.?\d*|\.\d+)");
    if (numbers.Count > 2000) numbers.Clear();
    return numbers[s] = m.Success ? float.Parse(m.Value, PLAIN) : 0;
  }
  static float Seconds(string s) { return s.EndsWith("ms") ? Number(s) / 1000 : Number(s); }
  static float Get(Props all, string name, float none) {
    string s;
    return all.TryGetValue(name, out s) ? Number(s) : none;
  }
  static string Word(Props all, string name, string none) {
    string s;
    return all.TryGetValue(name, out s) ? s : none;
  }
  static float Value(string s, Props all) { return Number(s.StartsWith("var(") ? all[s.Substring(4, s.Length - 5)] : s); }

  static Move MoveOf(string s, Props vars) {
    Move m = Move.None;
    if (s.StartsWith("var(")) s = vars[s.Substring(4, s.Length - 5)];
    int open = s.IndexOf('(');
    if (open < 0) return m;
    string[] n = s.Substring(open + 1).Split(',');
    float x = Number(n[0]), y = n.Length > 1 ? Number(n[1]) : 0;
    switch (s.Substring(0, open)) {
      case "translate": m.X = x; m.Y = y; break;
      case "translateX": m.X = x; break;
      case "translateY": m.Y = x; break;
      case "rotate": m.Turn = x; break;
      case "scale": m.ScaleX = m.ScaleY = x; break;
      case "scaleX": m.ScaleX = x; break;
      case "scaleY": m.ScaleY = x; break;
    }
    return m;
  }

  static Color ColorOf(string s) {
    if (s.Length == 4) s = "#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
    int rgb = int.Parse(s.Substring(1), NumberStyles.HexNumber, PLAIN);
    return Color.FromArgb(255, rgb >> 16, rgb >> 8 & 255, rgb & 255);
  }

  // --- moving ----------------------------------------------------------------

  static float Eased(Animation a, float u) {
    if (a.Ease == Ease.Linear) return u;
    if (a.Ease == Ease.Steps) return (float)Math.Floor(u * a.Steps) / a.Steps;
    float low = 0, high = 1, t = u;
    for (int i = 0; i < 12; i++) {
      t = (low + high) / 2;
      if (3 * (1 - t) * (1 - t) * t * a.X1 + 3 * (1 - t) * t * t * a.X2 + t * t * t < u) low = t; else high = t;
    }
    return 3 * (1 - t) * (1 - t) * t * a.Y1 + 3 * (1 - t) * t * t * a.Y2 + t * t * t;
  }

  static float Eval(Animation a, FloatStop[] stops, float at, ref int nextMs) {
    int last = stops.Length - 1;
    if (at >= 1) return stops[last].Value;
    int i = 0;
    while (i + 1 < last && stops[i + 1].At <= at) i++;
    float start = stops[i].At, end = stops[i + 1].At, from = stops[i].Value, to = stops[i + 1].Value;
    float span = end - start;
    if (from == to) {
      NextStep(a, end - at, ref nextMs);
      return from;
    }
    float frac = span > 0 ? (at - start) / span : 1;
    if (a.Ease == Ease.Steps) {
      int step = (int)Math.Floor(frac * a.Steps);
      float nextAt = start + (step + 1) * span / a.Steps;
      if (nextAt > end) nextAt = end;
      NextStep(a, nextAt - at, ref nextMs);
      return from + (to - from) * ((float)step / a.Steps);
    }
    if (a.Ease == Ease.Linear && nextMs > 125) nextMs = 125;
    return from + (to - from) * Eased(a, frac);
  }

  static Move Eval(Animation a, MoveStop[] stops, float at, ref int nextMs) {
    int last = stops.Length - 1;
    if (at >= 1) return stops[last].Value;
    int i = 0;
    while (i + 1 < last && stops[i + 1].At <= at) i++;
    float start = stops[i].At, end = stops[i + 1].At;
    Move from = stops[i].Value, to = stops[i + 1].Value;
    float span = end - start;
    if (from.Same(to)) {
      NextStep(a, end - at, ref nextMs);
      return from;
    }
    float frac = span > 0 ? (at - start) / span : 1;
    if (a.Ease == Ease.Steps) {
      int step = (int)Math.Floor(frac * a.Steps);
      float nextAt = start + (step + 1) * span / a.Steps;
      if (nextAt > end) nextAt = end;
      NextStep(a, nextAt - at, ref nextMs);
      return Move.Between(from, to, (float)step / a.Steps);
    }
    if (a.Ease == Ease.Linear && nextMs > 125) nextMs = 125;
    return Move.Between(from, to, Eased(a, frac));
  }

  static void NextStep(Animation a, float deltaAt, ref int nextMs) {
    if (deltaAt <= 0) return;
    double ms = Math.Ceiling(deltaAt * a.Lasts * 1000.0) + 1;
    if (ms < nextMs) nextMs = ms > int.MaxValue ? int.MaxValue : (int)ms;
  }

  static bool SameMove(Move? a, Move? b) {
    if (a.HasValue != b.HasValue) return false;
    return !a.HasValue || a.Value.Same(b.Value);
  }

  static RectangleF TransformBox(RectangleF r, Move m, PointF o) {
    float sx = Math.Max(.001f, m.ScaleX), sy = Math.Max(.001f, m.ScaleY);
    if (m.Turn == 0) {
      float x0 = (r.Left - o.X) * sx + m.X + o.X, x1 = (r.Right - o.X) * sx + m.X + o.X;
      float y0 = (r.Top - o.Y) * sy + m.Y + o.Y, y1 = (r.Bottom - o.Y) * sy + m.Y + o.Y;
      return RectangleF.FromLTRB(Math.Min(x0, x1), Math.Min(y0, y1), Math.Max(x0, x1), Math.Max(y0, y1));
    }
    double rad = m.Turn * Math.PI / 180.0;
    float c = (float)Math.Cos(rad), s = (float)Math.Sin(rad);
    float lx = (r.Left - o.X) * sx, rx = (r.Right - o.X) * sx, ty = (r.Top - o.Y) * sy, by = (r.Bottom - o.Y) * sy;
    float x1a = lx * c - ty * s, y1a = lx * s + ty * c;
    float x2a = rx * c - ty * s, y2a = rx * s + ty * c;
    float x3a = lx * c - by * s, y3a = lx * s + by * c;
    float x4a = rx * c - by * s, y4a = rx * s + by * c;
    float minX = Math.Min(Math.Min(x1a, x2a), Math.Min(x3a, x4a)) + m.X + o.X;
    float maxX = Math.Max(Math.Max(x1a, x2a), Math.Max(x3a, x4a)) + m.X + o.X;
    float minY = Math.Min(Math.Min(y1a, y2a), Math.Min(y3a, y4a)) + m.Y + o.Y;
    float maxY = Math.Max(Math.Max(y1a, y2a), Math.Max(y3a, y4a)) + m.Y + o.Y;
    return RectangleF.FromLTRB(minX, minY, maxX, maxY);
  }

  static RectangleF ApplyNodeTransform(Node n, RectangleF box, ref float maxStroke) {
    if (n.Now.HasValue) {
      Move m = n.Now.Value;
      box = TransformBox(box, m, Origin(n));
      maxStroke *= Math.Max(Math.Max(.001f, m.ScaleX), Math.Max(.001f, m.ScaleY));
    } else if (n.HasMatrix) {
      float x0 = box.Left * n.Sx + n.Tx, x1 = box.Right * n.Sx + n.Tx;
      float y0 = box.Top * n.Sy + n.Ty, y1 = box.Bottom * n.Sy + n.Ty;
      box = RectangleF.FromLTRB(Math.Min(x0, x1), Math.Min(y0, y1), Math.Max(x0, x1), Math.Max(y0, y1));
      maxStroke *= Math.Max(Math.Abs(n.Sx), Math.Abs(n.Sy));
    } else if (n.Kind == Kind.Svg && n.Parent != null) {
      box.Intersect(new RectangleF(0, 0, n.W, n.H));
      if (!box.IsEmpty) box.Offset(n.X, n.Y);
    }
    return box;
  }

  static RectangleF SubtreeBox(Node n, out float maxStroke) {
    maxStroke = 0;
    if (n.Kind == Kind.Skip) return RectangleF.Empty;
    RectangleF box = RectangleF.Empty;
    if (n.Kind != Kind.Group && n.Kind != Kind.Svg) {
      box = Bounds(n);
      if (n.HasStroke) maxStroke = n.StrokeWidth;
    }
    for (int i = 0; i < n.Kids.Count; i++) {
      float ks;
      RectangleF kb = SubtreeBox(n.Kids[i], out ks);
      if (!kb.IsEmpty) box = box.IsEmpty ? kb : RectangleF.Union(box, kb);
      if (ks > maxStroke) maxStroke = ks;
    }
    if (box.IsEmpty) return box;
    return ApplyNodeTransform(n, box, ref maxStroke);
  }

  static RectangleF WorldBox(Node n) {
    float maxStroke;
    RectangleF box = SubtreeBox(n, out maxStroke);
    if (box.IsEmpty) return box;
    for (Node p = n.Parent; p != null; p = p.Parent) {
      box = ApplyNodeTransform(p, box, ref maxStroke);
      if (box.IsEmpty) return box;
    }
    float edge = 1.5f + maxStroke;
    box.Inflate(edge, edge);
    return box;
  }

  static void Merge(List<RectangleF> rects) {
    for (int i = 0; i < rects.Count; i++) {
      for (int j = i + 1; j < rects.Count; j++) {
        RectangleF a = rects[i], b = rects[j], u = RectangleF.Union(a, b);
        if (a.IntersectsWith(b) || u.Width * u.Height <= a.Width * a.Height + b.Width * b.Height + 900) {
          rects[i] = u;
          rects.RemoveAt(j);
          j = i;
        }
      }
    }
  }

  /** Takes everything to where it is now, names the places that changed, and says when the next change falls. */
  public List<RectangleF> Step(long now, out bool isSmooth, out int nextMs) {
    isSmooth = false;
    nextMs = int.MaxValue;
    if (moving.Count == 0) return NONE;
    changed.Clear();
    if (born == 0) born = now;
    float age = (now - born) / 1000f;
    bool any = false;
    int cut = totalNodes;
    for (int i = 0; i < moving.Count; i++) {
      Node n = moving[i];
      Animation a = n.Moves;
      float t = age - a.Delay, opacity = n.BaseOpacity, dash = n.BaseDash, width = -1;
      Move? move = n.BaseMove;
      if (t < 0) {
        if (n.Rank < cut) cut = n.Rank;
        double wait = Math.Ceiling(-t * 1000.0) + 1;
        if (wait < nextMs) nextMs = wait > int.MaxValue ? int.MaxValue : (int)wait;
      } else if (a.IsEndless || t < a.Lasts) {
        if (n.Rank < cut) cut = n.Rank;
        float at = t / a.Lasts;
        at -= (float)Math.Floor(at);
        if (!a.IsEndless && a.Ease == Ease.Cubic) { isSmooth = true; if (nextMs > 33) nextMs = 33; }
        if (a.Opacity != null) opacity = Eval(a, a.Opacity, at, ref nextMs);
        if (a.Dash != null) dash = Eval(a, a.Dash, at, ref nextMs);
        if (a.Width != null) width = Eval(a, a.Width, at, ref nextMs);
        if (a.Move != null) move = Eval(a, a.Move, at, ref nextMs);
      }
      nextOp[i] = opacity;
      nextDash[i] = dash;
      nextW[i] = width;
      nextMove[i] = move;
      bool diff = opacity != n.Opacity || dash != n.Dash || width != n.Width || !SameMove(move, n.Now);
      dirtyNode[i] = diff;
      if (diff) {
        any = true;
        if (n.Opacity > .003f) {
          RectangleF oldSpot = WorldBox(n);
          if (!oldSpot.IsEmpty) changed.Add(oldSpot);
        }
      }
    }
    activeCut = cut;
    if (!any) return NONE;
    for (int i = 0; i < moving.Count; i++) {
      if (!dirtyNode[i]) continue;
      Node n = moving[i];
      bool geom = nextW[i] != n.Width || !SameMove(nextMove[i], n.Now) || n.Opacity <= .003f;
      if (nextW[i] != n.Width) {
        if (n.Path != null) { n.Path.Dispose(); n.Path = null; }
        n.HasBounds = false;
      }
      n.Opacity = nextOp[i];
      n.Dash = nextDash[i];
      n.Width = nextW[i];
      n.Now = nextMove[i];
      dirtyNode[i] = geom && n.Opacity > .003f;
    }
    for (int i = 0; i < moving.Count; i++) {
      if (!dirtyNode[i]) continue;
      RectangleF newSpot = WorldBox(moving[i]);
      if (!newSpot.IsEmpty) changed.Add(newSpot);
    }
    if (changed.Count > 1) Merge(changed);
    return changed.Count == 0 ? NONE : changed;
  }

  // --- painting --------------------------------------------------------------

  public void Paint(Graphics g) {
    RectangleF clip = g.ClipBounds;
    clip.Inflate(1, 1);
    Paint(g, root, 1, true, clip, true, 0, totalNodes);
  }

  /** Paints into a clipped window buffer, reusing a cached backdrop of the unmoving prefix for animated drawings. */
  public void PaintCached(Graphics g, Rectangle box, int left, int top, int widthPx, int heightPx, float scale, Color back) {
    int cut = activeCut;
    // Cache only animated drawings with a non-trivial static prefix and modest pixel area (~<= 240 KB).
    if (moving.Count == 0 || cut <= 2 || widthPx <= 0 || heightPx <= 0 || (long)widthPx * heightPx > 60000) {
      g.ResetTransform();
      g.SetClip(box);
      g.TranslateTransform(left, top);
      g.ScaleTransform(scale, scale);
      Paint(g);
      return;
    }
    bool rebuild = backdrop == null || backW != widthPx || backH != heightPx || backScale != scale || backColor != back || backCut > cut || cut - backCut >= 8;
    if (rebuild) {
      if (backdrop != null) backdrop.Dispose();
      backdrop = new Bitmap(widthPx, heightPx, PixelFormat.Format32bppPArgb);
      using (Graphics bg = Graphics.FromImage(backdrop)) {
        bg.SmoothingMode = SmoothingMode.AntiAlias;
        bg.PixelOffsetMode = PixelOffsetMode.HighQuality;
        bg.TextRenderingHint = TextRenderingHint.AntiAlias;
        bg.Clear(back);
        bg.ScaleTransform(scale, scale);
        Paint(bg, root, 1, true, new RectangleF(-1, -1, Width + 2, Height + 2), true, 0, cut);
      }
      backW = widthPx; backH = heightPx; backScale = scale; backColor = back; backCut = cut;
    }
    cut = backCut;
    g.ResetTransform();
    g.SetClip(box);
    CompositingMode cm = g.CompositingMode;
    InterpolationMode im = g.InterpolationMode;
    PixelOffsetMode pm = g.PixelOffsetMode;
    g.CompositingMode = CompositingMode.SourceCopy;
    g.InterpolationMode = InterpolationMode.NearestNeighbor;
    g.PixelOffsetMode = PixelOffsetMode.None;
    g.DrawImage(backdrop, box.X, box.Y, new Rectangle(box.X - left, box.Y - top, box.Width, box.Height), GraphicsUnit.Pixel);
    g.CompositingMode = cm;
    g.InterpolationMode = im;
    g.PixelOffsetMode = pm;
    if (cut >= totalNodes) return;
    g.TranslateTransform(left, top);
    g.ScaleTransform(scale, scale);
    RectangleF clip = new RectangleF((box.X - left) / scale - 1, (box.Y - top) / scale - 1, box.Width / scale + 2, box.Height / scale + 2);
    Paint(g, root, 1, true, clip, true, cut, totalNodes);
  }

  void Paint(Graphics g, Node n, float opacity, bool isRoot, RectangleF clip, bool hasClip, int minRank, int maxRank) {
    if (n.Kind == Kind.Skip || n.Rank >= maxRank || n.MaxRank < minRank) return;
    opacity *= n.Opacity;
    if (opacity <= .003f) return;
    bool isInner = n.Kind == Kind.Svg && !isRoot;
    if (isInner && hasClip) {
      RectangleF box = new RectangleF(n.X, n.Y, n.W, n.H);
      if (!box.IntersectsWith(clip)) return;
    }
    if (n.Kind == Kind.Group && n.IsStaticTree && hasClip && n.Kids.Count > 1) {
      if (!n.HasSubBounds) {
        float ms;
        RectangleF sb = SubtreeBox(n, out ms);
        if (!sb.IsEmpty) sb.Inflate(1 + ms, 1 + ms);
        n.SubBounds = sb;
        n.HasSubBounds = true;
      }
      if (n.SubBounds.IsEmpty || !n.SubBounds.IntersectsWith(clip)) return;
    }
    bool isMoved = n.Now.HasValue || n.HasMatrix || isInner;
    GraphicsState before = isMoved ? g.Save() : null;
    RectangleF subClip = clip;
    bool subHasClip = hasClip;
    if (n.Now.HasValue) {
      Move m = n.Now.Value;
      PointF o = Origin(n);
      g.TranslateTransform(m.X + o.X, m.Y + o.Y);
      g.RotateTransform(m.Turn);
      // Nothing can be painted flat.
      float sx = Math.Max(.001f, m.ScaleX), sy = Math.Max(.001f, m.ScaleY);
      g.ScaleTransform(sx, sy);
      g.TranslateTransform(-o.X, -o.Y);
      if (hasClip && m.Turn == 0) subClip = new RectangleF((clip.X - m.X - o.X) / sx + o.X, (clip.Y - m.Y - o.Y) / sy + o.Y, clip.Width / sx, clip.Height / sy);
      else subHasClip = false;
    } else if (n.HasMatrix) {
      if (n.Tx != 0 || n.Ty != 0) g.TranslateTransform(n.Tx, n.Ty);
      if (n.Sx != 1 || n.Sy != 1) g.ScaleTransform(n.Sx, n.Sy);
      if (hasClip && n.Sx > 0 && n.Sy > 0) subClip = new RectangleF((clip.X - n.Tx) / n.Sx, (clip.Y - n.Ty) / n.Sy, clip.Width / n.Sx, clip.Height / n.Sy);
      else subHasClip = false;
    } else if (isInner) {
      g.TranslateTransform(n.X, n.Y);
      g.SetClip(new RectangleF(0, 0, n.W, n.H), CombineMode.Intersect);
      if (hasClip) {
        RectangleF hit = RectangleF.Intersect(clip, new RectangleF(n.X, n.Y, n.W, n.H));
        subClip = new RectangleF(hit.X - n.X, hit.Y - n.Y, hit.Width, hit.Height);
      }
    }
    if (n.Rank >= minRank) {
      if (n.Kind == Kind.Text) Write(g, n, opacity, subClip, subHasClip);
      else if (n.Kind == Kind.Image) Show(g, n, subClip, subHasClip);
      else if (n.Kind != Kind.Group && n.Kind != Kind.Svg) Shape(g, n, opacity, subClip, subHasClip);
    }
    for (int i = 0; i < n.Kids.Count; i++) Paint(g, n.Kids[i], opacity, false, subClip, subHasClip, minRank, maxRank);
    if (isMoved) g.Restore(before);
  }

  static PointF Origin(Node n) {
    if (!n.HasOrigin) return PointF.Empty;
    if (n.HasOriginPoint) return n.OriginPoint;
    n.HasOriginPoint = true;
    if (!n.OriginFillBox) return n.OriginPoint = new PointF(n.OriginX, n.OriginY);
    RectangleF box = Bounds(n);
    return n.OriginPoint = new PointF(box.X + box.Width * n.OriginX / 100, box.Y + box.Height * n.OriginY / 100);
  }
  static RectangleF Bounds(Node n) {
    if (n.Kind == Kind.Group) {
      RectangleF all = RectangleF.Empty;
      for (int i = 0; i < n.Kids.Count; i++) {
        RectangleF kb = Bounds(n.Kids[i]);
        all = all.IsEmpty ? kb : RectangleF.Union(all, kb);
      }
      return all;
    }
    if (n.HasBounds) return n.RawBounds;
    if (n.Kind == Kind.Rect) {
      float w = n.Width >= 0 ? n.Width : n.W;
      n.RawBounds = w > 0 && n.H > 0 ? new RectangleF(n.X, n.Y, w, n.H) : RectangleF.Empty;
    } else if (n.Kind == Kind.Circle || n.Kind == Kind.Ellipse) {
      n.RawBounds = new RectangleF(n.X - n.W, n.Y - n.H, 2 * n.W, 2 * n.H);
    } else if (n.Kind == Kind.Image) {
      n.RawBounds = new RectangleF(0, 0, n.W, n.H);
    } else {
      n.RawBounds = PathOf(n).GetBounds();
    }
    n.HasBounds = true;
    return n.RawBounds;
  }

  static Color WithAlpha(Color c, float opacity) {
    return Color.FromArgb((int)Math.Round(255 * Math.Min(1, opacity)), c.R, c.G, c.B);
  }

  static void Shape(Graphics g, Node n, float opacity, RectangleF clip, bool hasClip) {
    if (hasClip) {
      RectangleF b = Bounds(n);
      float pad = n.HasStroke ? n.StrokeWidth + 1 : 1;
      if (b.Right + pad <= clip.Left || b.Left - pad >= clip.Right || b.Bottom + pad <= clip.Top || b.Top - pad >= clip.Bottom) return;
    }
    if (n.HasFill) {
      SolidBrush b = Brush1(WithAlpha(n.Fill, opacity * n.FillOpacity));
      if (n.Kind == Kind.Rect && n.Rx <= 0) {
        float w = n.Width >= 0 ? n.Width : n.W;
        if (w > 0 && n.H > 0) g.FillRectangle(b, n.X, n.Y, w, n.H);
      } else if (n.Kind == Kind.Circle || n.Kind == Kind.Ellipse) {
        g.FillEllipse(b, n.X - n.W, n.Y - n.H, 2 * n.W, 2 * n.H);
      } else {
        g.FillPath(b, PathOf(n));
      }
    }
    if (!n.HasStroke) return;
    GraphicsPath path = PathOf(n);
    Color sc = WithAlpha(n.Stroke, opacity);
    if (n.DashArray > 0) {
      using (Pen pen = new Pen(sc, n.StrokeWidth)) {
        if (n.RoundCap) pen.StartCap = pen.EndCap = LineCap.Round;
        pen.LineJoin = n.RoundJoin ? LineJoin.Round : LineJoin.Miter;
        float d = n.DashArray / n.StrokeWidth;
        pen.DashPattern = new[] { d, d };
        pen.DashOffset = n.Dash / n.StrokeWidth;
        g.DrawPath(pen, path);
      }
      return;
    }
    Pen p = strokePen ?? (strokePen = new Pen(sc, n.StrokeWidth));
    p.Color = sc;
    p.Width = n.StrokeWidth;
    p.StartCap = p.EndCap = n.RoundCap ? LineCap.Round : LineCap.Flat;
    p.LineJoin = n.RoundJoin ? LineJoin.Round : LineJoin.Miter;
    g.DrawPath(p, path);
  }

  static void Show(Graphics g, Node n, RectangleF clip, bool hasClip) {
    if (n.Picture == null || n.ClipShape == null) return;
    if (hasClip && (n.W <= clip.Left || 0 >= clip.Right || n.H <= clip.Top || 0 >= clip.Bottom)) return;
    float scale = Math.Max(n.W / n.Picture.Width, n.H / n.Picture.Height);
    GraphicsPath shape = PathOf(n.ClipShape);
    // A clip would leave the round corners ragged.
    using (TextureBrush brush = new TextureBrush(n.Picture, WrapMode.TileFlipXY)) {
      brush.TranslateTransform((n.W - n.Picture.Width * scale) / 2, (n.H - n.Picture.Height * scale) / 2);
      brush.ScaleTransform(scale, scale);
      InterpolationMode before = g.InterpolationMode;
      g.InterpolationMode = InterpolationMode.HighQualityBilinear;
      g.FillPath(brush, shape);
      g.InterpolationMode = before;
    }
  }

  public static Font FontOf(float size, int weight, bool isMono) {
    string key = size.ToString(PLAIN) + "|" + weight + isMono;
    Font font;
    // Both the reading and the painting thread ask.
    lock (fonts) {
      if (!fonts.TryGetValue(key, out font))
        fonts[key] = font = Named(isMono ? "Consolas" : weight == 600 ? FACE + " Semibold" : FACE, size, weight >= 700 ? FontStyle.Bold : FontStyle.Regular);
    }
    return font;
  }
  // The panel's font, and what Windows 10 has instead.
  static readonly string FACE = Named("Segoe UI Variable Text", 12, FontStyle.Regular).Name == "Segoe UI Variable Text" ? "Segoe UI Variable Text" : "Segoe UI";
  static Font Named(string name, float size, FontStyle style) { return new Font(name, size, style, GraphicsUnit.Pixel); }
  public static void Write(Graphics g, string s, Font font, SolidBrush brush, float x, float y) {
    using (GraphicsPath p = Letters(s, font, x, y)) Ink(g, p, brush);
  }
  static GraphicsPath Letters(string s, Font font, float x, float y) {
    FontFamily family = font.FontFamily;
    GraphicsPath p = new GraphicsPath();
    p.AddString(s, family, (int)font.Style, font.Size, new PointF(x, y - font.Size * family.GetCellAscent(font.Style) / family.GetEmHeight(font.Style)), TIGHT);
    return p;
  }
  /** DrawString comes out thinner than a browser's text. The outlines have its weight; light ink on a dark ground takes a
   *  second, fainter coat (measured against Edge: 0.6 for white). */
  public static void Ink(Graphics g, GraphicsPath letters, SolidBrush brush) {
    g.FillPath(brush, letters);
    Color c = brush.Color;
    float light = Math.Min(1, (.3f * c.R + .59f * c.G + .11f * c.B - 100) / 40);
    if (light > 0) g.FillPath(Brush2(Color.FromArgb((int)(c.A * .6f * light), c)), letters);
  }
  static void Write(Graphics g, Node n, float opacity, RectangleF clip, bool hasClip) {
    GraphicsPath letters = PathOf(n);
    RectangleF b = Bounds(n);
    if (hasClip && (b.Right + 1 <= clip.Left || b.Left - 1 >= clip.Right || b.Bottom + 1 <= clip.Top || b.Top - 1 >= clip.Bottom)) return;
    if (!g.IsVisible(b)) return;
    Ink(g, letters, Brush1(WithAlpha(n.Fill, opacity)));
  }

  // --- shapes ----------------------------------------------------------------

  static GraphicsPath PathOf(Node n) {
    if (n.Path != null) return n.Path;
    if (n.Kind == Kind.Text) {
      float left = n.Anchor == 0 ? 0 : RULER.MeasureString(n.Text, n.Font, PointF.Empty, TIGHT).Width * (n.Anchor == 2 ? 1 : .5f);
      return n.Path = Letters(n.Text, n.Font, n.X - left, n.Y);
    }
    GraphicsPath p = new GraphicsPath();
    if (n.Kind == Kind.Rect) Round(p, n.X, n.Y, n.Width >= 0 ? n.Width : n.W, n.H, n.Rx);
    else if (n.Kind == Kind.Circle || n.Kind == Kind.Ellipse) p.AddEllipse(n.X - n.W, n.Y - n.H, 2 * n.W, 2 * n.H);
    else if (n.Kind == Kind.Path) { Trace(p, n.PathData); n.PathData = null; }
    return n.Path = p;
  }

  public static void Round(GraphicsPath p, float x, float y, float w, float h, float r) {
    if (w <= 0 || h <= 0) return;
    r = Math.Min(r, Math.Min(w, h) / 2);
    if (r <= 0) { p.AddRectangle(new RectangleF(x, y, w, h)); return; }
    float d = 2 * r;
    p.AddArc(x, y, d, d, 180, 90);
    p.AddArc(x + w - d, y, d, d, 270, 90);
    p.AddArc(x + w - d, y + h - d, d, d, 0, 90);
    p.AddArc(x, y + h - d, d, d, 90, 90);
    p.CloseFigure();
  }

  static void Trace(GraphicsPath p, string d) {
    MatchCollection words = Regex.Matches(d, @"[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)");
    int i = 0;
    char what = 'M';
    PointF at = PointF.Empty, start = PointF.Empty, bend = PointF.Empty;
    Func<float> next = () => float.Parse(words[i++].Value, PLAIN);
    while (i < words.Count) {
      char previous = what;
      if (char.IsLetter(words[i].Value[0])) what = words[i++].Value[0];
      else if (what == 'M') what = 'L';
      else if (what == 'm') what = 'l';
      bool isFrom = char.IsLower(what);
      Func<PointF> point = () => {
        float x = next(), y = next();
        return isFrom ? new PointF(at.X + x, at.Y + y) : new PointF(x, y);
      };
      PointF to = at;
      switch (char.ToUpperInvariant(what)) {
        case 'M': to = start = point(); p.StartFigure(); break;
        case 'L': to = point(); p.AddLine(at, to); break;
        case 'H': to.X = next() + (isFrom ? at.X : 0); p.AddLine(at, to); break;
        case 'V': to.Y = next() + (isFrom ? at.Y : 0); p.AddLine(at, to); break;
        case 'C':
        case 'S':
          bool isAfter = "CcSs".IndexOf(previous) >= 0;
          PointF one = char.ToUpperInvariant(what) == 'C' ? point() : isAfter ? new PointF(2 * at.X - bend.X, 2 * at.Y - bend.Y) : at;
          bend = point();
          to = point();
          p.AddBezier(at, one, bend, to);
          break;
        case 'A':
          float r = next();
          next(); next();
          bool isLarge = next() != 0, isRight = next() != 0;
          to = point();
          Arc(p, at, to, r, isLarge, isRight);
          break;
        case 'Z': p.CloseFigure(); to = start; break;
        default: return;
      }
      at = to;
    }
  }

  /** A piece of a circle, the only arcs there are. */
  static void Arc(GraphicsPath p, PointF a, PointF b, float r, bool isLarge, bool isRight) {
    double dx = b.X - a.X, dy = b.Y - a.Y, long2 = dx * dx + dy * dy;
    if (long2 == 0) return;
    r = (float)Math.Max(r, Math.Sqrt(long2) / 2);
    double off = Math.Sqrt(Math.Max(0, r * r / long2 - .25)) * (isLarge == isRight ? -1 : 1);
    double cx = (a.X + b.X) / 2 - dy * off, cy = (a.Y + b.Y) / 2 + dx * off;
    double from = Math.Atan2(a.Y - cy, a.X - cx) * 180 / Math.PI, sweep = Math.Atan2(b.Y - cy, b.X - cx) * 180 / Math.PI - from;
    if (isRight && sweep < 0) sweep += 360;
    if (!isRight && sweep > 0) sweep -= 360;
    p.AddArc((float)(cx - r), (float)(cy - r), 2 * r, 2 * r, (float)from, (float)sweep);
  }

  public void Dispose() {
    if (backdrop != null) { backdrop.Dispose(); backdrop = null; }
    Free(root);
  }
  static void Free(Node n) {
    if (n.Path != null) n.Path.Dispose();
    if (n.Picture != null) n.Picture.Dispose();
    for (int i = 0; i < n.Kids.Count; i++) Free(n.Kids[i]);
  }
}
