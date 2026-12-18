using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Reflection;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace CodexLight.Desktop;

internal sealed class BrowserPreview : UserControl {
 sealed record Palette(
  bool Light,
  Color ChromeBg,
  Color CanvasBg,
  Color InputBg,
  Color InputFocusBg,
  Color Border,
  Color BorderFocus,
  Color Text,
  Color Muted,
  Color IconMuted,
  Color HoverBg,
  Color PressedBg,
  Color PillBg,
  Color PillBorder,
  Color Divider,
  Color TooltipBg,
  Color TooltipBorder,
  Color Accent,
  string AccentHex);

 sealed record ViewportPreset(string Id, string Label, ChromeGlyph Glyph, int Width, int Height);

 static readonly ViewportPreset[] Presets = [
  new("fit", "适应", ChromeGlyph.ViewportFit, 0, 0),
  new("desktop", "桌面", ChromeGlyph.ViewportDesktop, 1440, 900),
  new("tablet", "平板", ChromeGlyph.ViewportTablet, 768, 1024),
  new("mobile", "手机", ChromeGlyph.ViewportMobile, 390, 844),
 ];

 static readonly Lazy<string> AnnotationTemplate = new(() => {
  using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("CodeCang.PreviewAnnotationScript")
   ?? throw new InvalidOperationException("Missing embedded PreviewAnnotationScript resource.");
  using var reader = new StreamReader(stream);
  return reader.ReadToEnd();
 });

 readonly Panel chrome = new() { Dock = DockStyle.Top, Height = 42 };
 readonly Panel progressBar = new() { Dock = DockStyle.Top, Height = 2 };
 readonly Panel stage = new() { Dock = DockStyle.Fill };
 readonly Panel viewportFrame = new() { Dock = DockStyle.Fill };
 readonly WebView2 page = new() { Dock = DockStyle.Fill };
 readonly Panel statusBar = new() { Dock = DockStyle.Bottom, Height = 24, Visible = false };
 readonly Label statusLabel = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft, AutoEllipsis = true, Padding = new Padding(10, 0, 10, 0) };

 readonly Panel addressBox = new();
 readonly TextBox address = new() { BorderStyle = BorderStyle.None, PlaceholderText = "输入开发网址，如 localhost:5173" };

 readonly ChromeButton backBtn;
 readonly ChromeButton forwardBtn;
 readonly ChromeButton reloadBtn;
 readonly ChromeButton annotateBtn;
 readonly ChromeButton captureBtn;
 readonly ChromeButton deviceBtn;
 readonly ChromeButton externalBtn;
 readonly ChromeButton devtoolsBtn;
 readonly ChromeButton closeBtn;
 readonly ToolTip tips = new() { InitialDelay = 300, ReshowDelay = 120 };

 readonly Uri app;
 readonly Action<object> send;
 readonly Action<string> openExternal;
 readonly Action requestClose;
 readonly Task ready;

 Palette palette = BuildPalette(false, "codex");
 int presetIndex;
 bool viewportRotated;
 bool annotating, capturing, navigating, addressFocused;
 string? activeAnnotationNonce;
 int navigation;
 string? sharedOrigin;
 float loadProgress;
 int dividerAfterActionsX = -1, dividerBeforeCloseX = -1;
 readonly System.Windows.Forms.Timer progressTimer = new() { Interval = 30 };

 public BrowserPreview(CoreWebView2Environment environment, Uri app, Action<object> send, Action<string> openExternal, Action requestClose, bool light = false, string visualStyle = "codex") {
  this.app = app;
  this.send = send;
  this.openExternal = openExternal;
  this.requestClose = requestClose;
  DoubleBuffered = true;
  Font = new Font("Microsoft YaHei UI", 8.75f, FontStyle.Regular, GraphicsUnit.Point);

  tips.OwnerDraw = true;
  tips.Popup += (_, e) => {
   if (e.AssociatedControl == null) return;
   var text = tips.GetToolTip(e.AssociatedControl) ?? "";
   var sz = TextRenderer.MeasureText(text, Font, new Size(LogicalToDeviceUnits(280), 0), TextFormatFlags.SingleLine | TextFormatFlags.NoPadding);
   e.ToolTipSize = new Size(sz.Width + LogicalToDeviceUnits(16), sz.Height + LogicalToDeviceUnits(10));
  };
  tips.Draw += (_, e) => {
   var g = e.Graphics;
   g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
   using var bg = new SolidBrush(palette.TooltipBg);
   using var border = new Pen(palette.TooltipBorder, 1f);
   g.FillRectangle(bg, e.Bounds);
   g.DrawRectangle(border, 0, 0, e.Bounds.Width - 1, e.Bounds.Height - 1);
   TextRenderer.DrawText(g, e.ToolTipText, Font, e.Bounds, palette.Text, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding);
  };

  backBtn = MakeIconButton(ChromeGlyph.Back, "后退", () => { if (page.CanGoBack) page.GoBack(); });
  forwardBtn = MakeIconButton(ChromeGlyph.Forward, "前进", () => { if (page.CanGoForward) page.GoForward(); });
  reloadBtn = MakeIconButton(ChromeGlyph.Reload, "刷新", () => {
   if (navigating) page.CoreWebView2?.Stop();
   else page.CoreWebView2?.Reload();
  });
  annotateBtn = MakePillButton(ChromeGlyph.Target, "批注", "元素批注与样式编辑", ToggleAnnotation);
  captureBtn = MakeIconButton(ChromeGlyph.Camera, "截取当前视图", CaptureViewportAsync);
  deviceBtn = MakePillButton(ChromeGlyph.ViewportFit, "适应", "切换视口预设（右键旋转）", CycleViewportPreset);
  deviceBtn.SoftActive = true;
  deviceBtn.MouseUp += (_, e) => {
   if (e.Button == MouseButtons.Right && presetIndex > 0) {
    viewportRotated = !viewportRotated;
    LayoutViewport();
    ShowStatus($"视口已旋转：{CurrentViewportCaption()}");
   }
  };
  externalBtn = MakeIconButton(ChromeGlyph.External, "在系统浏览器中打开", () => {
   var url = page.CoreWebView2?.Source;
   if (!string.IsNullOrEmpty(url) && Allowed(url)) openExternal(url);
  });
  devtoolsBtn = MakeIconButton(ChromeGlyph.DevTools, "开发者工具", () => page.CoreWebView2?.OpenDevToolsWindow());
  closeBtn = MakeIconButton(ChromeGlyph.Close, "关闭预览", () => requestClose());

  backBtn.Enabled = false;
  forwardBtn.Enabled = false;
  reloadBtn.Enabled = false;
  annotateBtn.Enabled = false;
  captureBtn.Enabled = false;
  externalBtn.Enabled = false;
  devtoolsBtn.Enabled = false;

  address.Enabled = false;
  address.GotFocus += (_, _) => { addressFocused = true; addressBox.Invalidate(); BeginInvoke((Action)(() => { if (!IsDisposed) address.SelectAll(); })); };
  address.LostFocus += (_, _) => { addressFocused = false; addressBox.Invalidate(); };
  address.KeyDown += (_, e) => {
   if (e.KeyCode == Keys.Escape) {
    e.SuppressKeyPress = true;
    address.Text = page.CoreWebView2?.Source ?? "";
    page.Focus();
    return;
   }
   if (e.KeyCode != Keys.Enter) return;
   e.SuppressKeyPress = true;
   NavigateToInput();
  };

  addressBox.Padding = new Padding(10, 6, 10, 5);
  addressBox.Controls.Add(address);
  address.Dock = DockStyle.Fill;
  addressBox.Paint += PaintAddressBox;
  addressBox.Resize += (_, _) => addressBox.Invalidate();

  chrome.Controls.AddRange([backBtn, forwardBtn, reloadBtn, addressBox, annotateBtn, captureBtn, deviceBtn, externalBtn, devtoolsBtn, closeBtn]);
  chrome.Resize += (_, _) => LayoutChrome();
  chrome.Paint += (_, e) => {
   using var borderPen = new Pen(palette.Border);
   e.Graphics.DrawLine(borderPen, 0, chrome.Height - 1, chrome.Width, chrome.Height - 1);
   using var divPen = new Pen(palette.Divider);
   int divH = LogicalToDeviceUnits(16);
   int divTop = (chrome.Height - divH) / 2;
   if (dividerAfterActionsX > 0 && dividerAfterActionsX < chrome.Width)
    e.Graphics.DrawLine(divPen, dividerAfterActionsX, divTop, dividerAfterActionsX, divTop + divH);
   if (dividerBeforeCloseX > 0 && dividerBeforeCloseX < chrome.Width)
    e.Graphics.DrawLine(divPen, dividerBeforeCloseX, divTop, dividerBeforeCloseX, divTop + divH);
  };

  progressBar.Paint += (_, e) => {
   e.Graphics.Clear(palette.ChromeBg);
   if (loadProgress > 0f) {
    int fill = (int)Math.Round(progressBar.Width * Math.Clamp(loadProgress, 0f, 1f));
    using var brush = new SolidBrush(palette.Accent);
    e.Graphics.FillRectangle(brush, 0, 0, Math.Max(2, fill), progressBar.Height);
   }
  };
  progressTimer.Tick += (_, _) => {
   if (!navigating) { progressTimer.Stop(); loadProgress = 0f; progressBar.Invalidate(); return; }
   loadProgress = loadProgress < 0.85f ? loadProgress + (0.88f - loadProgress) * 0.14f : Math.Min(0.95f, loadProgress + 0.004f);
   progressBar.Invalidate();
  };

  viewportFrame.Controls.Add(page);
  stage.Controls.Add(viewportFrame);
  stage.Resize += (_, _) => LayoutViewport();

  statusBar.Controls.Add(statusLabel);
  statusBar.Paint += (_, e) => {
   using var pen = new Pen(palette.Border);
   e.Graphics.DrawLine(pen, 0, 0, statusBar.Width, 0);
  };

  Controls.Add(stage);
  Controls.Add(progressBar);
  Controls.Add(chrome);
  Controls.Add(statusBar);

  ApplyTheme(light, visualStyle);
  LayoutChrome();
  ShowStatus("正在准备网页预览…");
  ready = Start(environment);
 }

 static Palette BuildPalette(bool light, string style) {
  if (light) {
   return style switch {
    "claude" => new(true, Color.FromArgb(247, 245, 240), Color.FromArgb(239, 236, 229), Color.White, Color.White, Color.FromArgb(224, 219, 209), Color.FromArgb(201, 100, 66), Color.FromArgb(32, 32, 30), Color.FromArgb(115, 112, 104), Color.FromArgb(95, 92, 85), Color.FromArgb(234, 229, 220), Color.FromArgb(223, 217, 206), Color.FromArgb(241, 238, 231), Color.FromArgb(219, 213, 201), Color.FromArgb(222, 216, 206), Color.White, Color.FromArgb(214, 208, 197), Color.FromArgb(201, 100, 66), "#c96442"),
    "dsh" => new(true, Color.FromArgb(249, 250, 252), Color.FromArgb(241, 243, 247), Color.White, Color.White, Color.FromArgb(224, 229, 237), Color.FromArgb(77, 107, 254), Color.FromArgb(15, 17, 21), Color.FromArgb(100, 110, 128), Color.FromArgb(84, 94, 112), Color.FromArgb(235, 238, 245), Color.FromArgb(224, 229, 239), Color.FromArgb(242, 244, 249), Color.FromArgb(218, 224, 235), Color.FromArgb(222, 227, 236), Color.White, Color.FromArgb(212, 218, 230), Color.FromArgb(77, 107, 254), "#4d6bfe"),
    _ => new(true, Color.FromArgb(248, 249, 251), Color.FromArgb(240, 242, 246), Color.White, Color.White, Color.FromArgb(226, 229, 235), Color.FromArgb(59, 130, 246), Color.FromArgb(26, 31, 38), Color.FromArgb(107, 114, 128), Color.FromArgb(92, 99, 112), Color.FromArgb(234, 237, 243), Color.FromArgb(223, 228, 236), Color.FromArgb(241, 243, 247), Color.FromArgb(218, 223, 231), Color.FromArgb(223, 227, 234), Color.White, Color.FromArgb(214, 218, 226), Color.FromArgb(59, 130, 246), "#3b82f6"),
   };
  }
  return style switch {
   "claude" => new(false, Color.FromArgb(34, 34, 32), Color.FromArgb(24, 24, 22), Color.FromArgb(43, 43, 40), Color.FromArgb(49, 49, 45), Color.FromArgb(62, 61, 56), Color.FromArgb(217, 119, 87), Color.FromArgb(240, 238, 232), Color.FromArgb(156, 153, 144), Color.FromArgb(182, 179, 170), Color.FromArgb(52, 52, 48), Color.FromArgb(60, 59, 54), Color.FromArgb(42, 42, 39), Color.FromArgb(64, 63, 58), Color.FromArgb(56, 55, 51), Color.FromArgb(44, 43, 40), Color.FromArgb(70, 69, 63), Color.FromArgb(217, 119, 87), "#d97757"),
   "dsh" => new(false, Color.FromArgb(21, 22, 26), Color.FromArgb(15, 16, 19), Color.FromArgb(30, 32, 38), Color.FromArgb(36, 39, 47), Color.FromArgb(47, 50, 59), Color.FromArgb(99, 132, 255), Color.FromArgb(242, 244, 248), Color.FromArgb(146, 153, 168), Color.FromArgb(178, 184, 198), Color.FromArgb(40, 43, 51), Color.FromArgb(49, 53, 63), Color.FromArgb(31, 33, 40), Color.FromArgb(52, 56, 68), Color.FromArgb(45, 48, 58), Color.FromArgb(33, 35, 42), Color.FromArgb(60, 64, 78), Color.FromArgb(99, 132, 255), "#6384ff"),
   _ => new(false, Color.FromArgb(24, 25, 28), Color.FromArgb(17, 18, 20), Color.FromArgb(33, 35, 40), Color.FromArgb(39, 42, 48), Color.FromArgb(49, 52, 60), Color.FromArgb(76, 126, 247), Color.FromArgb(232, 234, 239), Color.FromArgb(146, 152, 165), Color.FromArgb(176, 182, 194), Color.FromArgb(44, 47, 55), Color.FromArgb(53, 57, 66), Color.FromArgb(34, 36, 42), Color.FromArgb(54, 58, 68), Color.FromArgb(46, 49, 57), Color.FromArgb(35, 37, 43), Color.FromArgb(62, 66, 76), Color.FromArgb(76, 126, 247), "#4c7ef7"),
  };
 }

 public void ApplyTheme(bool light, string visualStyle) {
  palette = BuildPalette(light, visualStyle);
  BackColor = palette.ChromeBg;
  ForeColor = palette.Text;
  chrome.BackColor = palette.ChromeBg;
  progressBar.BackColor = palette.ChromeBg;
  stage.BackColor = palette.CanvasBg;
  viewportFrame.BackColor = palette.Border;
  addressBox.BackColor = palette.ChromeBg;
  address.BackColor = addressFocused ? palette.InputFocusBg : palette.InputBg;
  address.ForeColor = palette.Text;
  statusBar.BackColor = palette.ChromeBg;
  statusLabel.ForeColor = palette.Muted;
  foreach (var btn in new[] { backBtn, forwardBtn, reloadBtn, annotateBtn, captureBtn, deviceBtn, externalBtn, devtoolsBtn, closeBtn }) {
   btn.SetPalette(palette);
  }
  Invalidate(true);
 }

 ChromeButton MakeIconButton(ChromeGlyph glyph, string tooltip, Action onClick) {
  var btn = new ChromeButton(glyph, null) { AccessibleName = tooltip };
  btn.Click += (_, _) => onClick();
  tips.SetToolTip(btn, tooltip);
  return btn;
 }

 ChromeButton MakePillButton(ChromeGlyph glyph, string caption, string tooltip, Action onClick) {
  var btn = new ChromeButton(glyph, caption) { AccessibleName = tooltip };
  btn.Click += (_, _) => onClick();
  tips.SetToolTip(btn, tooltip);
  return btn;
 }

 void LayoutChrome() {
  int h = LogicalToDeviceUnits(42);
  if (chrome.Height != h) chrome.Height = h;
  int pad = LogicalToDeviceUnits(8);
  int gap = LogicalToDeviceUnits(4);
  int groupGap = LogicalToDeviceUnits(11);
  int btnSize = LogicalToDeviceUnits(28);
  int top = (h - btnSize) / 2;

  int left = pad;
  foreach (var b in new[] { backBtn, forwardBtn, reloadBtn }) {
   b.SetBounds(left, top, btnSize, btnSize);
   left += btnSize + LogicalToDeviceUnits(2);
  }

  // Keep layout stable during slide open/close animations so toolbar buttons never collide.
  int layoutWidth = Math.Max(chrome.ClientSize.Width, LogicalToDeviceUnits(400));
  int right = layoutWidth - pad;
  int iconW = btnSize;
  int annotateW = annotateBtn.PreferredWidth(btnSize);
  int deviceW = deviceBtn.PreferredWidth(btnSize);

  void PlaceRight(Control c, int width, int spacing) {
   right -= width;
   c.SetBounds(right, top, width, btnSize);
   right -= spacing;
  }

  PlaceRight(closeBtn, iconW, groupGap);
  dividerBeforeCloseX = right + groupGap / 2;
  PlaceRight(devtoolsBtn, iconW, LogicalToDeviceUnits(2));
  PlaceRight(externalBtn, iconW, groupGap);
  dividerAfterActionsX = right + groupGap / 2;
  PlaceRight(deviceBtn, deviceW, gap);
  PlaceRight(captureBtn, iconW, gap);
  PlaceRight(annotateBtn, annotateW, LogicalToDeviceUnits(8));

  int addrLeft = left + LogicalToDeviceUnits(6);
  int addrWidth = Math.Max(LogicalToDeviceUnits(90), right - addrLeft);
  addressBox.SetBounds(addrLeft, top, addrWidth, btnSize);
  address.Top = Math.Max(2, (addressBox.Height - address.PreferredHeight) / 2);
  addressBox.Padding = new Padding(LogicalToDeviceUnits(10), Math.Max(3, (btnSize - address.PreferredHeight) / 2), LogicalToDeviceUnits(10), 2);
  chrome.Invalidate();
 }

 void PaintAddressBox(object? sender, PaintEventArgs e) {
  e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
  var rect = new RectangleF(0.5f, 0.5f, addressBox.Width - 1f, addressBox.Height - 1f);
  float radius = Math.Min(8f, rect.Height / 2f);
  var fill = addressFocused ? palette.InputFocusBg : palette.InputBg;
  address.BackColor = fill;
  using var path = RoundedRect(rect, radius);
  using var bgBrush = new SolidBrush(fill);
  using var pen = new Pen(addressFocused ? palette.BorderFocus : palette.Border, addressFocused ? 1.5f : 1f);
  e.Graphics.FillPath(bgBrush, path);
  e.Graphics.DrawPath(pen, path);
 }

 string CurrentViewportCaption() {
  var preset = Presets[presetIndex];
  if (preset.Width <= 0) return preset.Label;
  int w = viewportRotated ? preset.Height : preset.Width;
  int h = viewportRotated ? preset.Width : preset.Height;
  return $"{preset.Label} {w}×{h}";
 }

 void CycleViewportPreset() {
  presetIndex = (presetIndex + 1) % Presets.Length;
  viewportRotated = false;
  var preset = Presets[presetIndex];
  deviceBtn.Glyph = preset.Glyph;
  deviceBtn.Caption = preset.Label;
  deviceBtn.Active = presetIndex > 0;
  LayoutChrome();
  LayoutViewport();
  if (presetIndex == 0) HideStatus();
  else ShowStatus($"视口预设：{CurrentViewportCaption()}（右键可旋转横竖屏）");
 }

 void LayoutViewport() {
  var preset = Presets[presetIndex];
  if (preset.Width <= 0) {
   viewportFrame.Dock = DockStyle.Fill;
   viewportFrame.Padding = Padding.Empty;
   return;
  }
  viewportFrame.Dock = DockStyle.None;
  viewportFrame.Padding = new Padding(1);
  int targetW = LogicalToDeviceUnits(viewportRotated ? preset.Height : preset.Width);
  int targetH = LogicalToDeviceUnits(viewportRotated ? preset.Width : preset.Height);
  int availW = Math.Max(120, stage.ClientSize.Width - LogicalToDeviceUnits(24));
  int availH = Math.Max(120, stage.ClientSize.Height - LogicalToDeviceUnits(24));
  double scale = Math.Min(1.0, Math.Min((double)availW / targetW, (double)availH / targetH));
  int frameW = Math.Max(120, (int)Math.Round(targetW * scale)) + 2;
  int frameH = Math.Max(120, (int)Math.Round(targetH * scale)) + 2;
  int x = Math.Max(0, (stage.ClientSize.Width - frameW) / 2);
  int y = Math.Max(0, (stage.ClientSize.Height - frameH) / 2);
  viewportFrame.SetBounds(x, y, frameW, frameH);
 }

 void ShowStatus(string text) {
  statusLabel.Text = text;
  if (!statusBar.Visible) statusBar.Visible = true;
 }

 void HideStatus() {
  if (statusBar.Visible) statusBar.Visible = false;
 }

 void NavigateToInput() {
  var url = address.Text.Trim();
  if (string.IsNullOrEmpty(url)) return;
  if (!url.Contains("://")) url = "http://" + url;
  if (Allowed(url)) page.CoreWebView2?.Navigate(url);
  else ShowStatus("请输入有效的 HTTP 或 HTTPS 网页地址（不能指向码舱自身端口）。");
 }

 bool Allowed(string url) =>
  Uri.TryCreate(url, UriKind.Absolute, out var uri)
  && uri.Scheme is "http" or "https"
  && uri.UserInfo == ""
  && uri.Port != app.Port;

 void ResetAnnotator() {
  annotating = false;
  activeAnnotationNonce = null;
  annotateBtn.Active = false;
  annotateBtn.Caption = "批注";
  LayoutChrome();
 }

 async void ToggleAnnotation() {
  if (page.CoreWebView2 == null || !annotateBtn.Enabled) return;
  try {
   if (annotating) {
    await page.CoreWebView2.ExecuteScriptAsync("window.__ccAnnotationTeardown?.({silent:true})");
    if (IsDisposed) return;
    ResetAnnotator();
    HideStatus();
    return;
   }
   string nonce = Guid.NewGuid().ToString("N");
   string themeJson = JsonSerializer.Serialize(new { dark = !palette.Light, accent = palette.AccentHex });
   string script = AnnotationTemplate.Value
    .Replace("__CC_ANNOTATION_NONCE__", nonce, StringComparison.Ordinal)
    .Replace("__CC_ANNOTATION_THEME__", themeJson, StringComparison.Ordinal);
   annotating = true;
   activeAnnotationNonce = nonce;
   var result = await page.CoreWebView2.ExecuteScriptAsync(script);
   if (IsDisposed) return;
   if (result != "true") {
    ResetAnnotator();
    ShowStatus("无法在当前页面启动元素批注。");
    return;
   }
   annotateBtn.Active = true;
   annotateBtn.Caption = "退出";
   LayoutChrome();
   HideStatus();
   page.Focus();
  } catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException) {
   ResetAnnotator();
   ShowStatus("页面状态已变化，请重试批注。");
  }
 }

 async void CaptureViewportAsync() {
  if (page.CoreWebView2 == null || !captureBtn.Enabled || capturing) return;
  capturing = true;
  captureBtn.Enabled = false;
  try {
   using var ms = new MemoryStream();
   await page.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, ms);
   if (IsDisposed) return;
   if (ms.Length == 0 || ms.Length > 6 * 1024 * 1024) {
    ShowStatus("页面截图过大或为空。");
    return;
   }
   string dataUrl = "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
   send(new {
    type = "previewScreenshot",
    pageUrl = page.CoreWebView2.Source,
    pageTitle = page.CoreWebView2.DocumentTitle,
    screenshotDataUrl = dataUrl,
   });
   ShowStatus("当前网页截图已添加到对话附件。");
  } catch {
   if (!IsDisposed) ShowStatus("截图失败，请稍后重试。");
  } finally {
   capturing = false;
   if (!IsDisposed) captureBtn.Enabled = annotateBtn.Enabled;
  }
 }

 async Task HandleAnnotationCommitAsync(JsonElement root) {
  if (page.CoreWebView2 == null || capturing) return;
  capturing = true;
  int version = navigation;
  try {
   var submitMode = root.TryGetProperty("submitMode", out var modeProp) && modeProp.ValueKind == JsonValueKind.String
    ? modeProp.GetString() : "attach";
   if (!root.TryGetProperty("payload", out var payloadEl) || payloadEl.ValueKind != JsonValueKind.Object) return;

   string? screenshotDataUrl = null;
   try {
    using var rawPng = new MemoryStream();
    await page.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, rawPng);
    if (!IsDisposed && version == navigation && rawPng.Length > 0) {
     screenshotDataUrl = CropPngToDataUrl(rawPng, root);
    }
   } catch {
    screenshotDataUrl = null;
   }

   try {
    if (!IsDisposed && page.CoreWebView2 != null) {
     await page.CoreWebView2.ExecuteScriptAsync("window.__ccAnnotationFinish?.()");
    }
   } catch { }

   if (IsDisposed || version != navigation) return;
   ResetAnnotator();
   send(new {
    type = "previewAnnotation",
    submitMode = submitMode == "send" ? "send" : "attach",
    annotation = JsonSerializer.Deserialize<JsonElement>(payloadEl.GetRawText()),
    screenshotDataUrl,
   });
   ShowStatus(submitMode == "send" ? "批注已发送到当前对话。" : "批注与截图已添加到对话草稿。");
  } finally {
   capturing = false;
  }
 }

 static string? CropPngToDataUrl(MemoryStream rawPng, JsonElement root) {
  rawPng.Position = 0;
  using var full = new Bitmap(rawPng);
  int imgW = full.Width, imgH = full.Height;
  if (imgW <= 0 || imgH <= 0) return null;

  Rectangle crop = new(0, 0, imgW, imgH);
  if (root.TryGetProperty("cropRect", out var cr) && cr.ValueKind == JsonValueKind.Object
      && root.TryGetProperty("viewport", out var vp) && vp.ValueKind == JsonValueKind.Object
      && cr.TryGetProperty("x", out var rx) && cr.TryGetProperty("y", out var ry)
      && cr.TryGetProperty("width", out var rw) && cr.TryGetProperty("height", out var rh)
      && vp.TryGetProperty("width", out var vw) && vp.TryGetProperty("height", out var vh)) {
   double viewW = vw.GetDouble(), viewH = vh.GetDouble();
   if (viewW > 0 && viewH > 0) {
    double scaleX = imgW / viewW;
    double scaleY = imgH / viewH;
    int x = Math.Clamp((int)Math.Floor(rx.GetDouble() * scaleX), 0, imgW - 1);
    int y = Math.Clamp((int)Math.Floor(ry.GetDouble() * scaleY), 0, imgH - 1);
    int w = Math.Clamp((int)Math.Ceiling(rw.GetDouble() * scaleX), 1, imgW - x);
    int h = Math.Clamp((int)Math.Ceiling(rh.GetDouble() * scaleY), 1, imgH - y);
    if (w >= 4 && h >= 4) crop = new Rectangle(x, y, w, h);
   }
  }

  using var target = new Bitmap(crop.Width, crop.Height, PixelFormat.Format32bppArgb);
  using (var g = Graphics.FromImage(target)) {
   g.DrawImage(full, new Rectangle(0, 0, crop.Width, crop.Height), crop, GraphicsUnit.Pixel);
  }
  using var outStream = new MemoryStream();
  target.Save(outStream, ImageFormat.Png);
  if (outStream.Length == 0 || outStream.Length > 6 * 1024 * 1024) return null;
  return "data:image/png;base64," + Convert.ToBase64String(outStream.ToArray());
 }

 async Task Start(CoreWebView2Environment environment) {
  var options = environment.CreateCoreWebView2ControllerOptions();
  options.IsInPrivateModeEnabled = true;
  options.ProfileName = "CodeCangPreview";
  _ = page.Handle;
  await page.EnsureCoreWebView2Async(environment, options);
  if (IsDisposed) return;
  var core = page.CoreWebView2;
  core.Settings.AreHostObjectsAllowed = false;
  core.Settings.IsPasswordAutosaveEnabled = false;
  core.Settings.IsGeneralAutofillEnabled = false;
  core.Settings.IsWebMessageEnabled = true;
  core.PermissionRequested += (_, e) => { e.State = CoreWebView2PermissionState.Deny; e.Handled = true; };
  core.DownloadStarting += (_, e) => { e.Cancel = true; e.Handled = true; };
  core.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
  core.NewWindowRequested += (_, e) => {
   e.Handled = true;
   if (e.IsUserInitiated && Allowed(e.Uri)) core.Navigate(e.Uri);
  };
  core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
  core.WebResourceRequested += (_, e) => {
   if (Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var target) && target.Port == app.Port)
    e.Response = environment.CreateWebResourceResponse(null, 403, "Forbidden", "");
  };
  core.HistoryChanged += (_, _) => {
   if (IsDisposed) return;
   backBtn.Enabled = page.CanGoBack;
   forwardBtn.Enabled = page.CanGoForward;
  };
  core.NavigationStarting += (_, e) => {
   navigation++;
   ResetAnnotator();
   annotateBtn.Enabled = false;
   captureBtn.Enabled = false;
   if (!Allowed(e.Uri) || capturing && !new Uri(e.Uri).IsLoopback) {
    e.Cancel = true;
    ShowStatus("无法预览该地址。");
    return;
   }
   navigating = true;
   reloadBtn.Glyph = ChromeGlyph.Stop;
   loadProgress = 0.12f;
   progressTimer.Start();
   progressBar.Invalidate();
  };
  core.SourceChanged += (_, _) => {
   if (!addressFocused) address.Text = core.Source;
   bool valid = Allowed(core.Source);
   externalBtn.Enabled = valid;
   reloadBtn.Enabled = valid;
  };
  core.NavigationCompleted += (_, e) => {
   navigating = false;
   reloadBtn.Glyph = ChromeGlyph.Reload;
   progressTimer.Stop();
   loadProgress = 0f;
   progressBar.Invalidate();
   bool ok = e.IsSuccess && Allowed(core.Source);
   annotateBtn.Enabled = ok;
   captureBtn.Enabled = ok;
   externalBtn.Enabled = ok;
   reloadBtn.Enabled = ok;
   devtoolsBtn.Enabled = true;
   backBtn.Enabled = page.CanGoBack;
   forwardBtn.Enabled = page.CanGoForward;
   if (ok) HideStatus();
   else ShowStatus("载入失败 · " + e.WebErrorStatus);
  };
  core.WebMessageReceived += (_, e) => {
   if (!annotating || activeAnnotationNonce == null || !Allowed(e.Source) || e.Source != core.Source || e.WebMessageAsJson.Length > 262144) return;
   try {
    using var payload = JsonDocument.Parse(e.WebMessageAsJson);
    var data = payload.RootElement;
    if (data.ValueKind != JsonValueKind.Object) return;
    if (!data.TryGetProperty("nonce", out var nonceProp) || nonceProp.ValueKind != JsonValueKind.String || nonceProp.GetString() != activeAnnotationNonce) return;
    if (!data.TryGetProperty("ccPreview", out var kindProp) || kindProp.ValueKind != JsonValueKind.String) return;
    var kind = kindProp.GetString();
    if (kind == "annotationCancel") {
     ResetAnnotator();
     HideStatus();
     return;
    }
    if (kind == "annotationCommit") {
     var cloned = data.Clone();
     BeginInvoke((Action)(async () => await HandleAnnotationCommitAsync(cloned)));
    }
   } catch (JsonException) { }
  };

  address.Enabled = true;
  devtoolsBtn.Enabled = true;
  ShowStatus("输入开发网址后按 Enter 打开（例如 localhost:5173）");
 }

 public async void Receive(string json) {
  string? id = null;
  try {
   using var message = JsonDocument.Parse(json);
   var data = message.RootElement;
   var action = data.GetProperty("action").GetString();
   if (action == "inspect") id = data.GetProperty("id").GetString();
   await ready.WaitAsync(TimeSpan.FromSeconds(15));
   if (IsDisposed) return;
   send(new { type = "previewOpened" });
   if (action is "open" or "toggle") {
    if (data.TryGetProperty("url", out var urlEl) && urlEl.ValueKind == JsonValueKind.String) {
     var target = urlEl.GetString()?.Trim();
     if (!string.IsNullOrEmpty(target) && Allowed(target)) {
      address.Text = target;
      page.CoreWebView2?.Navigate(target);
      return;
     }
    }
    address.Focus();
    address.SelectAll();
    return;
   }
   if (id == null) return;
   if (capturing) throw new InvalidOperationException("已有截图请求");
   capturing = true;
   try { await Inspect(data, id); }
   finally { capturing = false; }
  } catch (Exception ex) when (ex is not OutOfMemoryException) {
   if (IsDisposed) return;
   ShowStatus("预览失败 · " + ex.GetType().Name);
   if (id != null) send(new { type = "previewResult", id, error = "无法读取网页，请打开目标页面并检查载入状态。" });
  }
 }

 async Task Inspect(JsonElement data, string id) {
  var url = data.GetProperty("url").GetString() ?? "";
  var selector = data.GetProperty("selector").GetString() ?? "";
  var expected = data.GetProperty("origin").GetString();
  var delay = data.GetProperty("delayMs").GetInt32();
  if (selector.Length > 512 || delay < 0 || delay > 3000) throw new InvalidDataException();
  var core = page.CoreWebView2;
  if (url != "") {
   if (!Allowed(url) || !new Uri(url).IsLoopback) throw new InvalidDataException();
   var loaded = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
   void Done(object? sender, CoreWebView2NavigationCompletedEventArgs e) => loaded.TrySetResult(e.IsSuccess);
   core.NavigationCompleted += Done;
   try {
    core.Navigate(url);
    if (!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(18))) throw new InvalidDataException();
   } finally { core.NavigationCompleted -= Done; }
  }
  if (!Allowed(core.Source) || !new Uri(core.Source).IsLoopback || !annotateBtn.Enabled) throw new InvalidDataException();
  var origin = new Uri(core.Source).GetLeftPart(UriPartial.Authority);
  if (!string.IsNullOrEmpty(expected) && origin != expected) throw new InvalidDataException();
  int version = navigation;
  ShowStatus("当前对话正在查看网页");
  await Task.Delay(delay);
  if (IsDisposed || version != navigation) throw new InvalidOperationException();
  var info = await core.ExecuteScriptAsync("(" + Describe + ")(document.querySelector(" + JsonSerializer.Serialize(selector == "" ? "body" : selector) + "))");
  if (info == "null" || info.Length > 12000) throw new InvalidDataException();
  using var bytes = new MemoryStream();
  await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Jpeg, bytes);
  if (IsDisposed || version != navigation || bytes.Length > 2200000) throw new InvalidDataException();
  sharedOrigin = origin;
  send(new { type = "previewResult", id, origin = sharedOrigin, info, image = "data:image/jpeg;base64," + Convert.ToBase64String(bytes.ToArray()) });
  ShowStatus("截图已返回当前对话 · 关闭预览可停止共享");
 }

 protected override void Dispose(bool disposing) {
  if (disposing) {
   progressTimer.Stop();
   progressTimer.Dispose();
   tips.Dispose();
  }
  base.Dispose(disposing);
 }

 static GraphicsPath RoundedRect(RectangleF r, float radius) {
  float d = radius * 2f;
  var path = new GraphicsPath();
  path.AddArc(r.X, r.Y, d, d, 180, 90);
  path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
  path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
  path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
  path.CloseFigure();
  return path;
 }

 enum ChromeGlyph { Back, Forward, Reload, Stop, Target, Camera, ViewportFit, ViewportDesktop, ViewportTablet, ViewportMobile, External, DevTools, Close }

 sealed class ChromeButton : Control {
  ChromeGlyph glyph;
  string? caption;
  bool hovered, pressed, active, softActive;
  Palette palette = BuildPalette(false, "codex");

  [System.ComponentModel.DesignerSerializationVisibility(System.ComponentModel.DesignerSerializationVisibility.Hidden)]
  public ChromeGlyph Glyph { get => glyph; set { glyph = value; Invalidate(); } }
  [System.ComponentModel.DesignerSerializationVisibility(System.ComponentModel.DesignerSerializationVisibility.Hidden)]
  public string? Caption { get => caption; set { caption = value; Invalidate(); } }
  [System.ComponentModel.DesignerSerializationVisibility(System.ComponentModel.DesignerSerializationVisibility.Hidden)]
  public bool Active { get => active; set { active = value; Invalidate(); } }
  [System.ComponentModel.DesignerSerializationVisibility(System.ComponentModel.DesignerSerializationVisibility.Hidden)]
  public bool SoftActive { get => softActive; set { softActive = value; Invalidate(); } }

  public ChromeButton(ChromeGlyph glyph, string? caption) {
   this.glyph = glyph;
   this.caption = caption;
   SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.Selectable, true);
   Cursor = Cursors.Hand;
  }

  public void SetPalette(Palette p) { palette = p; Invalidate(); }

  public int PreferredWidth(int height) {
   if (string.IsNullOrEmpty(caption)) return height;
   int iconPx = (int)Math.Ceiling(Math.Min(height * 0.46f, LogicalToDeviceUnits(13)));
   int gap = LogicalToDeviceUnits(5);
   int padX = LogicalToDeviceUnits(9);
   int textW = TextRenderer.MeasureText(caption, Font, new Size(int.MaxValue, height), TextFormatFlags.SingleLine | TextFormatFlags.NoPadding).Width;
   return padX * 2 + iconPx + gap + textW;
  }

  protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hovered = true; Invalidate(); }
  protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hovered = false; pressed = false; Invalidate(); }
  protected override void OnMouseDown(MouseEventArgs e) { base.OnMouseDown(e); if (e.Button == MouseButtons.Left) { pressed = true; Invalidate(); } }
  protected override void OnMouseUp(MouseEventArgs e) { base.OnMouseUp(e); pressed = false; Invalidate(); }
  protected override void OnEnabledChanged(EventArgs e) { base.OnEnabledChanged(e); Cursor = Enabled ? Cursors.Hand : Cursors.Default; Invalidate(); }

  protected override void OnPaint(PaintEventArgs e) {
   var g = e.Graphics;
   g.SmoothingMode = SmoothingMode.AntiAlias;
   g.PixelOffsetMode = PixelOffsetMode.HighQuality;
   g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
   g.Clear(palette.ChromeBg);

   bool hasText = !string.IsNullOrEmpty(caption);
   var rect = new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f);
   float radius = Math.Min(7f, rect.Height / 2f);

   Color fg;
   if (active && !softActive) {
    using var path = RoundedRect(rect, radius);
    using var fill = new SolidBrush(pressed ? Color.FromArgb(225, palette.Accent) : palette.Accent);
    g.FillPath(fill, path);
    fg = Color.White;
   } else if (active && softActive) {
    using var path = RoundedRect(rect, radius);
    using var fill = new SolidBrush(Color.FromArgb(palette.Light ? (hovered ? 36 : 24) : (hovered ? 52 : 36), palette.Accent));
    using var border = new Pen(Color.FromArgb(palette.Light ? 130 : 155, palette.Accent), 1f);
    g.FillPath(fill, path);
    g.DrawPath(border, path);
    fg = palette.Accent;
   } else if (hasText) {
    using var path = RoundedRect(rect, radius);
    var fillColor = !Enabled ? palette.ChromeBg : pressed ? palette.PressedBg : hovered ? palette.HoverBg : palette.PillBg;
    using var fill = new SolidBrush(fillColor);
    using var border = new Pen(Enabled && hovered ? palette.BorderFocus : palette.PillBorder, 1f);
    g.FillPath(fill, path);
    if (Enabled) g.DrawPath(border, path);
    fg = Enabled ? palette.Text : Color.FromArgb(100, palette.Muted);
   } else {
    if (Enabled && (hovered || pressed)) {
     using var path = RoundedRect(rect, 6.5f);
     using var fill = new SolidBrush(pressed ? palette.PressedBg : palette.HoverBg);
     g.FillPath(fill, path);
    }
    fg = !Enabled ? Color.FromArgb(95, palette.Muted) : hovered || pressed ? palette.Text : palette.IconMuted;
   }

   float iconSize = Math.Min(Height * 0.46f, LogicalToDeviceUnits(13));
   float iy = (Height - iconSize) / 2f;
   float ix;
   int textW = 0;
   float gap = LogicalToDeviceUnits(5);
   if (hasText) {
    textW = TextRenderer.MeasureText(g, caption, Font, new Size(int.MaxValue, Height), TextFormatFlags.SingleLine | TextFormatFlags.NoPadding).Width;
    float contentW = iconSize + gap + textW;
    ix = Math.Max(LogicalToDeviceUnits(6), (Width - contentW) / 2f);
   } else {
    ix = (Width - iconSize) / 2f;
   }

   using var pen = new Pen(fg, 1.4f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round };
   DrawGlyph(g, pen, glyph, new RectangleF(ix, iy, iconSize, iconSize));

   if (hasText) {
    var textRect = new Rectangle((int)Math.Round(ix + iconSize + gap), 0, Math.Max(1, textW + 2), Height);
    TextRenderer.DrawText(g, caption, Font, textRect, fg, TextFormatFlags.VerticalCenter | TextFormatFlags.Left | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding);
   }
  }

  static void DrawGlyph(Graphics g, Pen p, ChromeGlyph kind, RectangleF b) {
   float l = b.Left, t = b.Top, r = b.Right, bt = b.Bottom, cx = l + b.Width / 2f, cy = t + b.Height / 2f, w = b.Width, h = b.Height;
   switch (kind) {
    case ChromeGlyph.Back:
     g.DrawLine(p, r - w * 0.14f, cy, l + w * 0.16f, cy);
     g.DrawLines(p, [new PointF(cx - w * 0.02f, t + h * 0.18f), new PointF(l + w * 0.16f, cy), new PointF(cx - w * 0.02f, bt - h * 0.18f)]);
     break;
    case ChromeGlyph.Forward:
     g.DrawLine(p, l + w * 0.14f, cy, r - w * 0.16f, cy);
     g.DrawLines(p, [new PointF(cx + w * 0.02f, t + h * 0.18f), new PointF(r - w * 0.16f, cy), new PointF(cx + w * 0.02f, bt - h * 0.18f)]);
     break;
    case ChromeGlyph.Reload:
     g.DrawArc(p, l + 1.2f, t + 1.2f, w - 2.4f, h - 2.4f, -40, 285);
     g.DrawLines(p, [new PointF(r - w * 0.34f, t + h * 0.12f), new PointF(r - w * 0.1f, t + h * 0.14f), new PointF(r - w * 0.1f, t + h * 0.38f)]);
     break;
    case ChromeGlyph.Stop:
    case ChromeGlyph.Close:
     g.DrawLine(p, l + w * 0.24f, t + h * 0.24f, r - w * 0.24f, bt - h * 0.24f);
     g.DrawLine(p, r - w * 0.24f, t + h * 0.24f, l + w * 0.24f, bt - h * 0.24f);
     break;
    case ChromeGlyph.Target:
     g.DrawEllipse(p, l + w * 0.21f, t + h * 0.21f, w * 0.58f, h * 0.58f);
     g.DrawLine(p, cx, t + h * 0.04f, cx, t + h * 0.22f);
     g.DrawLine(p, cx, bt - h * 0.22f, cx, bt - h * 0.04f);
     g.DrawLine(p, l + w * 0.04f, cy, l + w * 0.22f, cy);
     g.DrawLine(p, r - w * 0.22f, cy, r - w * 0.04f, cy);
     break;
    case ChromeGlyph.Camera:
     using (var path = RoundedRect(new RectangleF(l + 0.8f, t + h * 0.24f, w - 1.6f, h * 0.64f), 2.2f)) g.DrawPath(p, path);
     g.DrawLines(p, [new PointF(l + w * 0.32f, t + h * 0.24f), new PointF(l + w * 0.4f, t + h * 0.1f), new PointF(r - w * 0.4f, t + h * 0.1f), new PointF(r - w * 0.32f, t + h * 0.24f)]);
     g.DrawEllipse(p, cx - w * 0.15f, cy - h * 0.08f, w * 0.3f, h * 0.3f);
     break;
    case ChromeGlyph.ViewportFit: {
     float arm = w * 0.26f;
     float m = w * 0.1f;
     g.DrawLines(p, [new PointF(l + m, t + m + arm), new PointF(l + m, t + m), new PointF(l + m + arm, t + m)]);
     g.DrawLines(p, [new PointF(r - m - arm, t + m), new PointF(r - m, t + m), new PointF(r - m, t + m + arm)]);
     g.DrawLines(p, [new PointF(r - m, bt - m - arm), new PointF(r - m, bt - m), new PointF(r - m - arm, bt - m)]);
     g.DrawLines(p, [new PointF(l + m + arm, bt - m), new PointF(l + m, bt - m), new PointF(l + m, bt - m - arm)]);
     break;
    }
    case ChromeGlyph.ViewportDesktop:
     using (var path = RoundedRect(new RectangleF(l + 0.8f, t + h * 0.1f, w - 1.6f, h * 0.58f), 1.8f)) g.DrawPath(p, path);
     g.DrawLine(p, cx, t + h * 0.68f, cx, bt - h * 0.12f);
     g.DrawLine(p, cx - w * 0.22f, bt - h * 0.1f, cx + w * 0.22f, bt - h * 0.1f);
     break;
    case ChromeGlyph.ViewportTablet:
     using (var path = RoundedRect(new RectangleF(l + w * 0.14f, t + 0.8f, w * 0.72f, h - 1.6f), 2f)) g.DrawPath(p, path);
     g.DrawLine(p, cx - 1f, bt - h * 0.18f, cx + 1f, bt - h * 0.18f);
     break;
    case ChromeGlyph.ViewportMobile:
     using (var path = RoundedRect(new RectangleF(l + w * 0.23f, t + 0.8f, w * 0.54f, h - 1.6f), 2f)) g.DrawPath(p, path);
     g.DrawLine(p, cx - 1f, bt - h * 0.18f, cx + 1f, bt - h * 0.18f);
     break;
    case ChromeGlyph.External:
     g.DrawLines(p, [new PointF(cx, t + h * 0.18f), new PointF(l + w * 0.14f, t + h * 0.18f), new PointF(l + w * 0.14f, bt - h * 0.14f), new PointF(r - w * 0.18f, bt - h * 0.14f), new PointF(r - w * 0.18f, cy)]);
     g.DrawLine(p, cx - w * 0.04f, cy + h * 0.04f, r - w * 0.14f, t + h * 0.14f);
     g.DrawLines(p, [new PointF(cx + w * 0.14f, t + h * 0.14f), new PointF(r - w * 0.14f, t + h * 0.14f), new PointF(r - w * 0.14f, cy - h * 0.14f)]);
     break;
    case ChromeGlyph.DevTools:
     g.DrawLines(p, [new PointF(cx - w * 0.16f, t + h * 0.24f), new PointF(l + w * 0.08f, cy), new PointF(cx - w * 0.16f, bt - h * 0.24f)]);
     g.DrawLines(p, [new PointF(cx + w * 0.16f, t + h * 0.24f), new PointF(r - w * 0.08f, cy), new PointF(cx + w * 0.16f, bt - h * 0.24f)]);
     break;
   }
  }
 }

 const string Describe = """
 element=>{
  const viewport={width:innerWidth,height:innerHeight,dpr:devicePixelRatio};
  if(!element)return {viewport,found:false};
  const chain=[];
  for(let el=element;el&&chain.length<7;el=el.parentElement){
   if(el.id){chain.unshift('#'+CSS.escape(el.id));break;}
   const index=el.parentElement?Array.prototype.indexOf.call(el.parentElement.children,el)+1:1;
   chain.unshift(el.localName+':nth-child('+index+')');
  }
  const style=getComputedStyle(element),rect=element.getBoundingClientRect();
  const fields=['display','position','padding','margin','gap','color','backgroundColor','font','borderRadius','transform','transition','animation'];
  const animations=document.getAnimations().slice(0,12).map(a=>({name:String(a.animationName||a.transitionProperty||'').slice(0,80),state:a.playState,time:a.currentTime,duration:a.effect?.getTiming().duration}));
  return {page:(location.origin+location.pathname).slice(0,512),viewport,selector:chain.join(' > ').slice(0,512),
   tag:element.localName,classes:String(element.className).slice(0,180),rect:rect.toJSON(),
   style:Object.fromEntries(fields.map(key=>[key,style[key].slice(0,160)])),animations};
 }
 """;
}
