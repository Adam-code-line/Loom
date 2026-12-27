import sharp from "sharp";

/**
 * 图片像素尺寸（服务端唯一实现）。
 *
 * 用途：附件落盘时顺手写入 `DocumentAttachment.width/height`，图片画廊据此按真实
 * 比例占位（避免瀑布流首屏抖动）。读的是文件头元数据，不做整图解码。
 *
 * 边界：任何解析失败都返回 `null` 而不是抛错——尺寸只是增强信息，
 * 不能因为一张格式怪异的图让上传 / 剪藏失败。
 */
export interface ImageSize {
  width: number;
  height: number;
}

export async function readImageSize(bytes: Uint8Array): Promise<ImageSize | null> {
  try {
    const meta = await sharp(bytes).metadata();
    // EXIF 旋转过的图（手机竖拍）按展示方向取宽高，否则画廊会出现横竖颠倒的占位。
    const width = meta.autoOrient?.width ?? meta.width;
    const height = meta.autoOrient?.height ?? meta.height;
    if (!width || !height) return null;
    return { width, height };
  } catch {
    return null;
  }
}
