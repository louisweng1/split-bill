// 帳本封面：內建風景照，以及把使用者的照片縮小到能存進資料庫的大小。

export const PRESETS = { tokyo: '東京鐵塔', lake: '湖光山色', beach: '海邊' };
export const presetUrl = (id, small) => Object.hasOwn(PRESETS, id) ? `covers/${id}${small ? '-s' : ''}.jpg` : null;

// 內容來自其他人的上傳，只接受純 JPEG 資料，不接受任何網址。
export const isPhoto = d => typeof d === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(d);

const MAX_CHARS = 600000; // 和 firestore.rules 的上限一致

/** 縮到長邊 1600 以內的 JPEG。重新繪製時會一併去掉拍攝地點等隱藏資訊。 */
export async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    for (const [side, quality] of [[1600, 0.8], [1400, 0.7], [1200, 0.6], [900, 0.5]]) {
      const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; // 透明 PNG 的底色
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      const data = c.toDataURL('image/jpeg', quality);
      if (isPhoto(data) && data.length <= MAX_CHARS) return data;
    }
    throw new Error('照片縮小後仍然太大');
  } finally { URL.revokeObjectURL(url); }
}
