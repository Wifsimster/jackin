//! Copie de l'écran distant, d'où sortent les images à dessiner.

use ironrdp_client::rdp::DesktopUpdate;

/// Six `u16` petit-boutistes en tête de chaque image : taille de l'écran, position, taille.
pub const HEADER: usize = 12;

/// Gauche, haut, droite et bas, bords droit et bas exclus.
type Area = (usize, usize, usize, usize);

/// Les zones modifiées s'accumulent tant que la page est occupée.
#[derive(Default)]
pub(crate) struct Screen {
    pixels: Vec<u32>,
    width: usize,
    height: usize,
    dirty: Option<Area>,
}

impl Screen {
    pub fn apply(&mut self, update: DesktopUpdate) {
        let (buffer, width, height, region) = update.into_parts();
        let (width, height) = (usize::from(width.get()), usize::from(height.get()));
        if (width, height) != (self.width, self.height) {
            *self = Self {
                pixels: vec![0; width * height],
                width,
                height,
                dirty: Some((0, 0, width, height)),
            };
        }
        let (left, top) = (usize::from(region.left), usize::from(region.top));
        let (right, bottom) = (
            usize::from(region.right) + 1,
            usize::from(region.bottom) + 1,
        );
        for (row, line) in (top..bottom).zip(buffer.chunks_exact(right - left)) {
            let start = row * width;
            self.pixels[start + left..start + right].copy_from_slice(line);
        }
        self.dirty = Some(match self.dirty {
            None => (left, top, right, bottom),
            Some((l, t, r, b)) => (l.min(left), t.min(top), r.max(right), b.max(bottom)),
        });
    }

    pub fn is_dirty(&self) -> bool {
        self.dirty.is_some()
    }

    /// Ce qui a changé depuis la dernière image.
    pub fn take(&mut self) -> Option<Tile<'_>> {
        let area = self.dirty.take()?;
        Some(Tile { screen: self, area })
    }
}

/// Une zone de l'écran, lue sur place : elle s'écrit directement là où la page la prendra.
pub struct Tile<'a> {
    screen: &'a Screen,
    area: Area,
}

impl Tile<'_> {
    pub fn header(&self) -> [u8; HEADER] {
        let (left, top, right, bottom) = self.area;
        let mut header = [0; HEADER];
        let values = [
            self.screen.width,
            self.screen.height,
            left,
            top,
            right - left,
            bottom - top,
        ];
        for (slot, value) in header.as_chunks_mut::<2>().0.iter_mut().zip(values) {
            *slot = (value as u16).to_le_bytes();
        }
        header
    }

    /// Octets qu'occupe l'écran entier.
    pub fn whole(&self) -> usize {
        self.screen.width * self.screen.height * 4
    }

    /// Octets de cette zone, quatre par pixel.
    pub fn size(&self) -> usize {
        let (left, top, right, bottom) = self.area;
        (right - left) * (bottom - top) * 4
    }

    /// Écrit la zone en RGBA. `target` fait [`Self::size`] octets.
    pub fn write(&self, target: &mut [u8]) {
        let (left, top, right, bottom) = self.area;
        let lines = target.chunks_exact_mut((right - left) * 4);
        for (row, line) in (top..bottom).zip(lines) {
            let start = row * self.screen.width;
            let source = &self.screen.pixels[start + left..start + right];
            for (pixel, &p) in line.as_chunks_mut::<4>().0.iter_mut().zip(source) {
                *pixel = [(p >> 16) as u8, (p >> 8) as u8, p as u8, 255];
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroU16;

    use ironrdp_pdu::geometry::InclusiveRectangle;

    use super::*;

    fn update(left: u16, top: u16, right: u16, bottom: u16, color: u32) -> DesktopUpdate {
        let size = NonZeroU16::new(4).unwrap();
        let count = usize::from(right - left + 1) * usize::from(bottom - top + 1);
        let region = InclusiveRectangle {
            left,
            top,
            right,
            bottom,
        };
        DesktopUpdate::new(vec![color; count], size, size, region).unwrap()
    }

    #[test]
    fn changed_areas_merge_into_one_tile() {
        let mut screen = Screen::default();
        screen.apply(update(0, 0, 3, 3, 0));
        let whole = screen.take().unwrap();
        assert_eq!((whole.size(), whole.whole()), (64, 64));
        assert!(screen.take().is_none());

        screen.apply(update(1, 1, 1, 1, 0x0011_2233));
        screen.apply(update(2, 2, 2, 2, 0x0044_5566));
        let tile = screen.take().unwrap();
        assert_eq!(tile.header(), [4, 0, 4, 0, 1, 0, 1, 0, 2, 0, 2, 0]);
        let mut pixels = vec![0; tile.size()];
        tile.write(&mut pixels);
        assert_eq!(pixels[..4], [0x11, 0x22, 0x33, 255]);
        assert_eq!(pixels[12..], [0x44, 0x55, 0x66, 255]);
    }
}
