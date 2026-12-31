//! Premultiplied GPU surfaces. The compositor owns motion between lyric cues.
use image::RgbaImage;
use windows::{
    core::{w, Interface, Result},
    Win32::{
        Foundation::{HMODULE, HWND, POINT},
        Graphics::{
            Direct2D::{Common::*, *},
            Direct3D::D3D_DRIVER_TYPE_HARDWARE,
            Direct3D11::*,
            DirectComposition::*,
            DirectWrite::*,
            Dxgi::{Common::*, IDXGIDevice},
        },
    },
};
use windows_numerics::{Matrix3x2, Vector2};

pub type Visual = IDCompositionVisual2;
pub type Color = D2D1_COLOR_F;
pub fn color(hex: &str, a: f32) -> Color {
    let n = u32::from_str_radix(hex.trim_start_matches('#'), 16).unwrap_or(0xffffff);
    Color {
        r: ((n >> 16) & 255) as f32 / 255.,
        g: ((n >> 8) & 255) as f32 / 255.,
        b: (n & 255) as f32 / 255.,
        a,
    }
}
pub fn point(x: f32, y: f32) -> Vector2 {
    Vector2 { X: x, Y: y }
}
pub fn rect(x: f32, y: f32, w: f32, h: f32) -> D2D_RECT_F {
    D2D_RECT_F {
        left: x,
        top: y,
        right: x + w,
        bottom: y + h,
    }
}
pub struct Canvas<'a> {
    pub rt: &'a ID2D1RenderTarget,
    brush: ID2D1SolidColorBrush,
    pub write: &'a IDWriteFactory,
}
impl Canvas<'_> {
    pub unsafe fn fill(&self, x: f32, y: f32, w: f32, h: f32, r: f32, col: Color) {
        self.brush.SetColor(&col);
        self.rt.FillRoundedRectangle(
            &D2D1_ROUNDED_RECT {
                rect: rect(x, y, w, h),
                radiusX: r,
                radiusY: r,
            },
            &self.brush,
        );
    }
    pub unsafe fn line(&self, a: (f32, f32), b: (f32, f32), thick: f32, col: Color) {
        self.brush.SetColor(&col);
        self.rt
            .DrawLine(point(a.0, a.1), point(b.0, b.1), &self.brush, thick, None);
    }
    pub unsafe fn label(
        &self,
        text: &str,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        size: f32,
        col: Color,
        center: bool,
    ) -> Result<()> {
        if text.is_empty() || w <= 0. {
            return Ok(());
        }
        let layout = layout(self.write, text, size, w, h)?;
        if center {
            layout.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER)?
        }
        self.text(&layout, x, y, col);
        Ok(())
    }
    pub unsafe fn text(&self, l: &IDWriteTextLayout, x: f32, y: f32, col: Color) {
        self.brush.SetColor(&col);
        self.rt
            .DrawTextLayout(point(x, y), l, &self.brush, D2D1_DRAW_TEXT_OPTIONS_CLIP);
    }
    pub unsafe fn image(&self, im: &RgbaImage, w: f32, h: f32, opacity: f32) -> Result<()> {
        let bitmap = self.rt.CreateBitmap(
            D2D_SIZE_U {
                width: im.width(),
                height: im.height(),
            },
            Some(im.as_ptr().cast()),
            4 * im.width(),
            &D2D1_BITMAP_PROPERTIES {
                pixelFormat: D2D1_PIXEL_FORMAT {
                    format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
                },
                dpiX: 96.,
                dpiY: 96.,
            },
        )?;
        self.rt.DrawBitmap(
            &bitmap,
            Some(&rect(0., 0., w, h)),
            opacity,
            D2D1_BITMAP_INTERPOLATION_MODE_LINEAR,
            None,
        );
        Ok(())
    }
}
pub unsafe fn layout(
    write: &IDWriteFactory,
    text: &str,
    size: f32,
    w: f32,
    h: f32,
) -> Result<IDWriteTextLayout> {
    let font = write.CreateTextFormat(
        w!("Microsoft YaHei UI"),
        None,
        DWRITE_FONT_WEIGHT_SEMI_BOLD,
        DWRITE_FONT_STYLE_NORMAL,
        DWRITE_FONT_STRETCH_NORMAL,
        size,
        w!("zh-CN"),
    )?;
    font.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
    font.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
    write.CreateTextLayout(&text.encode_utf16().collect::<Vec<_>>(), &font, w, h)
}
pub struct Graphics {
    d2d: ID2D1Device,
    context: ID3D11DeviceContext,
    pub device: IDCompositionDesktopDevice,
    pub write: IDWriteFactory,
    target: IDCompositionTarget,
    pub root: Visual,
    pub scale: f32,
}
impl Graphics {
    pub unsafe fn new(hwnd: HWND) -> Result<Self> {
        // Reuse only the thread-safe hardware device. HWND, surfaces, D2D and
        // composition targets belong to one opening and are detached on close.
        static DEVICE: std::sync::Mutex<Option<ID3D11Device>> = std::sync::Mutex::new(None);
        let mut cache = DEVICE.lock().unwrap_or_else(|e| e.into_inner());
        if cache
            .as_ref()
            .is_some_and(|d| d.GetDeviceRemovedReason().is_err())
        {
            *cache = None;
        }
        if cache.is_none() {
            let mut d3d = None;
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut d3d),
                None,
                None,
            )?;
            *cache = d3d;
        }
        let d3d = cache.as_ref().unwrap();
        let context = d3d.GetImmediateContext()?;
        let dxgi: IDXGIDevice = d3d.cast()?;
        drop(cache);
        let d2d = D2D1CreateDevice(&dxgi, None)?;
        let device: IDCompositionDesktopDevice = DCompositionCreateDevice2(&d2d)?;
        let target = device.CreateTargetForHwnd(hwnd, true)?;
        let root = device.CreateVisual()?;
        target.SetRoot(&root)?;
        device.Commit()?;
        Ok(Self {
            device,
            d2d,
            context,
            root,
            target,
            write: DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?,
            scale: 1.,
        })
    }
    pub unsafe fn group(&self, parent: &Visual, x: f32, y: f32) -> Result<Visual> {
        let v = self.device.CreateVisual()?;
        v.SetOffsetX2(x * self.scale)?;
        v.SetOffsetY2(y * self.scale)?;
        parent.AddVisual(&v, true, None)?;
        Ok(v)
    }
    pub unsafe fn clip(
        &self,
        v: &Visual,
        w: f32,
        h: f32,
        r: f32,
    ) -> Result<IDCompositionRectangleClip> {
        let c = self.device.CreateRectangleClip()?;
        c.SetLeft2(0.)?;
        c.SetTop2(0.)?;
        c.SetRight2(w * self.scale)?;
        c.SetBottom2(h * self.scale)?;
        if r > 0. {
            let r = r.min(w / 2.).min(h / 2.) * self.scale;
            c.SetTopLeftRadiusX2(r)?;
            c.SetTopLeftRadiusY2(r)?;
            c.SetTopRightRadiusX2(r)?;
            c.SetTopRightRadiusY2(r)?;
            c.SetBottomLeftRadiusX2(r)?;
            c.SetBottomLeftRadiusY2(r)?;
            c.SetBottomRightRadiusX2(r)?;
            c.SetBottomRightRadiusY2(r)?;
        }
        v.SetClip(&c)?;
        Ok(c)
    }
    pub unsafe fn surface(&self, w: f32, h: f32) -> Result<IDCompositionSurface> {
        self.device.CreateSurface(
            (w * self.scale).ceil() as u32,
            (h * self.scale).ceil() as u32,
            DXGI_FORMAT_B8G8R8A8_UNORM,
            DXGI_ALPHA_MODE_PREMULTIPLIED,
        )
    }
    pub unsafe fn paint(
        &self,
        surface: &IDCompositionSurface,
        draw: impl FnOnce(&Canvas) -> Result<()>,
    ) -> Result<()> {
        let mut o = POINT::default();
        let ctx: ID2D1DeviceContext = surface.BeginDraw(None, &mut o)?;
        let result = (|| {
            let rt: &ID2D1RenderTarget = &ctx;
            rt.SetDpi(96., 96.);
            rt.SetTransform(&Matrix3x2 {
                M11: self.scale,
                M22: self.scale,
                M12: 0.,
                M21: 0.,
                M31: o.x as f32,
                M32: o.y as f32,
            });
            rt.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
            rt.Clear(Some(&Color::default()));
            let brush = rt.CreateSolidColorBrush(&color("", 1.), None)?;
            draw(&Canvas {
                rt,
                brush,
                write: &self.write,
            })
        })();
        surface.EndDraw()?;
        result
    }
    pub unsafe fn layer(
        &self,
        parent: &Visual,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        draw: impl FnOnce(&Canvas) -> Result<()>,
    ) -> Result<Visual> {
        let v = self.group(parent, x, y)?;
        let s = self.surface(w, h)?;
        self.paint(&s, draw)?;
        v.SetContent(&s)?;
        Ok(v)
    }
    pub unsafe fn rotate(&self, v: &Visual, angle: f32, playing: bool) -> Result<()> {
        let t = self.device.CreateRotateTransform()?;
        t.SetCenterX2(16. * self.scale)?;
        t.SetCenterY2(16. * self.scale)?;
        if playing {
            let a = self.device.CreateAnimation()?;
            a.AddCubic(0., angle, 18., 0., 0.)?;
            a.AddRepeat(20., 20.)?;
            a.End(86400., angle)?;
            t.SetAngle(&a)?;
        } else {
            t.SetAngle2(angle)?
        }
        v.SetTransform(&t)
    }
    pub unsafe fn animate(
        &self,
        points: &[(f64, f32)],
        now: f64,
        playing: bool,
        fixed: impl FnOnce(f32) -> Result<()>,
        moving: impl FnOnce(&IDCompositionAnimation) -> Result<()>,
    ) -> Result<()> {
        let mut at = now;
        let mut value = points[0].1;
        let mut steps = Vec::new();
        for pair in points.windows(2) {
            let (start, x) = pair[0];
            let (end, y) = pair[1];
            if end <= now {
                value = y;
                continue;
            }
            if end <= start {
                continue;
            }
            let slope = (y - x) / (end - start) as f32;
            if now > start {
                value = x + slope * (now - start) as f32
            }
            if !playing {
                return fixed(value * self.scale);
            }
            if start > at {
                steps.push((at - now, value, 0.));
                at = start
            }
            steps.push((at - now, value, slope));
            at = end;
            value = y;
        }
        if steps.is_empty() {
            return fixed(value * self.scale);
        }
        let a = self.device.CreateAnimation()?;
        for (t, v, slope) in steps {
            a.AddCubic(t, v * self.scale, slope * self.scale, 0., 0.)?
        }
        a.End(at - now, value * self.scale)?;
        moving(&a)
    }
}

impl Drop for Graphics {
    fn drop(&mut self) {
        unsafe {
            let _ = self.target.SetRoot(None);
            let _ = self.root.RemoveAllVisuals();
            let _ = self.root.SetContent(None);
            let _ = self.device.Commit();
            let _ = self.device.WaitForCommitCompletion();
            // Flush deferred D3D destruction before returning the device to the cache.
            self.d2d.ClearResources(0);
            self.context.ClearState();
            self.context.Flush();
            if let Ok(device) = self
                .context
                .GetDevice()
                .and_then(|d| d.cast::<windows::Win32::Graphics::Dxgi::IDXGIDevice3>())
            {
                device.Trim();
            }
        }
    }
}
