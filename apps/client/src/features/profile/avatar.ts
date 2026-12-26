const avatarSize = 256;
const maxAvatarBytes = 256 * 1024;

export async function prepareAvatar(file: File): Promise<string> {
  if (!file.size || (file.type && !file.type.startsWith("image/"))) {
    throw new Error("请选择图片文件。");
  }
  const image = await createImageBitmap(file);
  try {
    const side = Math.min(image.width, image.height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = avatarSize;
    const context = canvas.getContext("2d");
    if (!context || !side) throw new Error("无法读取图片。");
    context.imageSmoothingQuality = "high";
    context.drawImage(
      image,
      (image.width - side) / 2,
      (image.height - side) / 2,
      side,
      side,
      0,
      0,
      avatarSize,
      avatarSize,
    );

    // Browsers without a WebP encoder can return PNG directly.
    let url = canvas.toDataURL("image/webp", 0.88);
    if (!url.startsWith("data:image/webp;") && !url.startsWith("data:image/png;")) {
      url = canvas.toDataURL("image/png");
    }
    const payload = url.split(",")[1];
    if (!payload || atob(payload).length > maxAvatarBytes) {
      throw new Error("请选择另一张图片。");
    }
    return url;
  } finally {
    image.close();
  }
}
