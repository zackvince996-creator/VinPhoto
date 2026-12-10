function rand(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function makeDemoFiles(): Promise<File[]> {
  const w = 720;
  const h = 480;
  const n = 12;
  const random = rand(42);
  const stars = Array.from({ length: 70 }, () => ({
    orbit: 30 + random() * 210,
    base: random() * Math.PI * 2,
    r: random() > 0.82 ? 2.5 : 1.9,
    tone: random(),
  }));
  const files: File[] = [];
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法生成示例");
  const poleX = 470;
  const poleY = 86;
  for (let i = 0; i < n; i++) {
    const shiftX = i >= 6 ? 5 : 0;
    const shiftY = i >= 6 ? -3 : 0;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#07101c");
    sky.addColorStop(1, "#14110e");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    ctx.setTransform(1, 0, 0, 1, shiftX, shiftY);
    for (const star of stars) {
      const a = star.base + i * 0.04;
      const x = poleX + Math.cos(a) * star.orbit;
      const y = poleY + Math.sin(a) * star.orbit * 0.72;
      ctx.fillStyle = star.tone > 0.8 ? "#f3e6c4" : "#d5e4ff";
      ctx.beginPath();
      ctx.arc(x, y, star.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#121712";
    ctx.beginPath();
    ctx.moveTo(-20, 330);
    ctx.lineTo(80, 280);
    ctx.lineTo(150, 340);
    ctx.lineTo(230, 250);
    ctx.lineTo(340, 360);
    ctx.lineTo(460, 290);
    ctx.lineTo(560, 350);
    ctx.lineTo(760, 300);
    ctx.lineTo(760, 520);
    ctx.lineTo(-20, 520);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#1c1814";
    ctx.fillRect(250, 300, 70, 90);
    ctx.fillStyle = "#e2b15a";
    ctx.fillRect(270, 322, 14, 18);
    ctx.fillRect(294, 322, 12, 18);
    ctx.fillStyle = "#2a241c";
    ctx.fillRect(0, 390, 760, 120);
    if (i === 3) {
      ctx.strokeStyle = "#fffaf0";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(80, 70);
      ctx.lineTo(250, 128);
      ctx.stroke();
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
    if (!blob) throw new Error("示例导出失败");
    const name = `vin-demo-${String(i + 1).padStart(2, "0")}.jpg`;
    files.push(new File([blob], name, { type: "image/jpeg", lastModified: Date.UTC(2024, 5, 1, 22, 0, i * 8) }));
    await new Promise<void>((r) => setTimeout(r, 0));
  }
  return files;
}
