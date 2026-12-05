export async function createQrCodeDataUrl(value: string): Promise<string> {
  const QRCode = await import("qrcode");
  const svg = await QRCode.toString(value, {
    color: {
      dark: "#111827",
      light: "#ffffff"
    },
    errorCorrectionLevel: "M",
    margin: 1,
    type: "svg",
    width: 260
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
