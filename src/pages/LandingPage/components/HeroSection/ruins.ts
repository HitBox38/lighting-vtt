import { breakIntersections, compute, type Segments } from "visibility-polygon";

export type Point = { x: number; y: number };
type Ink = CanvasRenderingContext2D;

// Coordinates on Dyson Logos' 2400 × 1788 drawing (see public/landing/ATTRIBUTION.md).
export const start = { x: 1035, y: 723 };
export const gate = { x: 1540, y: 738 };
const tau = 2 * Math.PI;
const strokes: Segments = [];
for (const line of [
  [651,1025, 960,781, 1118,781], [1189,781, 1449,781, 1449,750],
  [1449,699, 1449,623], [1449,575, 1449,542, 2037,542, 2037,733, 1835,733, 2014,1012],
  [1449,665, 945,665, 829,532], [1449,750, 1449,816, 1693,816],
  [1632,816, 1632,658, 1667,658], [1737,550, 1737,580], [1737,610, 1737,786, 1832,765],
  [1810,620, 1960,620], [621,962, 810,770, 866,730], [904,702, 944,667],
  [615,786, 480,575, 742,357, 821,460, 564,668], [742,660, 880,557],
  [717,705, 567,830], [799,768, 680,647, 585,721], [617,468, 690,554],
  [1638,836, 1846,1173, 1961,1098], [1785,857, 1894,1011, 1968,961],
  [1289,291, 1289,201, 1746,201, 1746,262], [1289,354, 1289,438, 1530,438, 1530,340, 1631,340],
  [867,238, 867,395, 990,395, 990,477, 1149,477, 1149,371, 1064,371, 1064,238, 867,238],
  [1064,371, 1064,403], [990,395, 990,298],
]) {
  for (let i = 2; i < line.length; i += 2) {
    strokes.push([[line[i - 2], line[i - 1]], [line[i], line[i + 1]]]);
  }
}
const walls = breakIntersections(strokes);

function randomSequence() {
  let seed = 490;
  return () => (seed = seed * 16807 % 2147483647) / 2147483647;
}

function paper(ctx: Ink) {
  const random = randomSequence();
  const tile = document.createElement("canvas");
  tile.width = tile.height = 256;
  const pen = tile.getContext("2d")!;
  const noise = pen.createImageData(256, 256);
  for (let i = 0; i < noise.data.length; i += 4) {
    const grain = random() * 255;
    noise.data[i] = noise.data[i + 1] = noise.data[i + 2] = grain;
    noise.data[i + 3] = 255;
  }
  pen.putImageData(noise, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = "overlay";
  for (const size of [1, 4, 17, 64]) {
    ctx.setTransform(size, 0, 0, size, 0, 0);
    ctx.globalAlpha = size === 1 ? 0.22 : 0.19;
    ctx.fillStyle = ctx.createPattern(tile, "repeat")!;
    ctx.fillRect(0, 0, ctx.canvas.width / size, ctx.canvas.height / size);
  }
  ctx.restore();
}

// Add chipped flagstones inside the halls, keeping the artist's hatching on top.
function stone(ctx: Ink) {
  const random = randomSequence();
  ctx.save();
  ctx.clip(new Path2D(
    "M479 575L742 355 824 457 735 541 854 516 951 665H1447V543H2038V735H1835L2012 1012 2139 1284 1904 1442 1795 1229 1843 1135 1631 817H1446V780H960L645 1024 549 834 641 756Z " +
    "M1290 201H1746V330H1530V437H1290Z M866 236H1065V373H1149V478H991V394H866Z " +
    "M384 898L660 970 564 1298 325 1262Z",
  ));
  ctx.fillStyle = "#363636";
  ctx.fillRect(300, 150, 1870, 1320);
  for (let row = 0; row < 36; row++) {
    for (let col = 0; col < 43; col++) {
      const x = col * 44 + 300;
      const y = row * 39 + 157;
      const shade = Math.floor(65 + random() * 30);
      ctx.fillStyle = `rgb(${shade} ${shade} ${shade})`;
      ctx.beginPath();
      ctx.moveTo(x + 1, y + 3 + random() * 6);
      ctx.lineTo(x + random() * 8 + 2, y + 1);
      ctx.lineTo(x + 41, y + random() * 2);
      ctx.lineTo(x + 43, y + 35 - random() * 2);
      ctx.lineTo(x + 38 - random() * 4, y + 38);
      ctx.lineTo(x + 2, y + 37);
      ctx.fill();
      if (random() < 0.23) {
        ctx.strokeStyle = "#23232399";
        ctx.beginPath();
        ctx.moveTo(x + 1, y + 23);
        ctx.lineTo(x + 11, y + 16);
        ctx.lineTo(x + 10, y + 12);
        ctx.lineTo(x + 20 + random() * 13, y + 4);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

function texture(image: HTMLImageElement) {
  const sheet = document.createElement("canvas");
  sheet.width = image.naturalWidth;
  sheet.height = image.naturalHeight;
  const ctx = sheet.getContext("2d")!;
  ctx.fillStyle = "#202020";
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  stone(ctx);
  paper(ctx);

  // screen(ground, 1 - ink) = 1 - (1 - ground) * ink.
  ctx.globalCompositeOperation = "difference";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.globalCompositeOperation = "multiply";
  ctx.drawImage(image, 0, 0);
  ctx.globalCompositeOperation = "difference";
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  return sheet;
}

function bloom(ctx: Ink, { x, y }: Point, radius: number, colors: string[]) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function light(ctx: Ink, source: Point, radius: number, cold = false) {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const colors = cold
    ? ["#cafff8", "#68ead3", "#279283", "#12403a", "#001616", "#000"]
    : ["#ffffda", "#ffda92", "#ffb361", "#b06224", "#3f210c", "#000"];
  ctx.globalAlpha = 0.46;
  bloom(ctx, source, radius, colors);
  const path = new Path2D();
  for (const [x, y] of compute([source.x, source.y], walls)) path.lineTo(x, y);
  path.closePath();
  ctx.clip(path);
  ctx.globalAlpha = 0.96;
  bloom(ctx, source, radius, colors);
  ctx.restore();
}

function specks(ctx: Ink, source: Point, radius: number, cold = false) {
  const random = randomSequence();
  ctx.save();
  ctx.translate(source.x, source.y);
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = cold ? "#78ffe6" : "#ffc06a";
  for (let i = 0; i < 155; i++) {
    const r = radius * random();
    const a = random() * tau;
    const size = 0.45 + random() ** 5 * 2;
    ctx.globalAlpha = (1 - r / radius) * (0.35 + random() * 0.65);
    ctx.beginPath();
    ctx.arc(r * Math.cos(a), r * Math.sin(a), size, 0, tau);
    ctx.fill();
  }
  ctx.restore();
}

const lamps = [{ x: 772, y: 856 }, { x: 1350, y: 373 }, { x: 1830, y: 1004 }];
const beacons = [{ x: 1096, y: 666 }, { x: 1194, y: 782 }, { x: 1290, y: 666 }, { x: 1388, y: 782 }];

function brazier(ctx: Ink, point: Point, cold: boolean) {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  bloom(ctx, point, cold ? 100 : 160, cold
    ? ["#46aaa7", "#00433f", "#001416", "#000"]
    : ["#e78520", "#843405", "#301202", "#000"]);
  ctx.globalCompositeOperation = "source-over";
  ctx.translate(point.x, point.y);
  ctx.rotate(0.52);
  if (cold) ctx.scale(0.75, 0.75);
  ctx.fillStyle = cold ? "#083336" : "#51200d";
  ctx.strokeStyle = cold ? "#a9fffd" : "#ffe897";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 20, 0, tau);
  ctx.fill();
  ctx.stroke();
  ctx.setLineDash([4, 9.35]);
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.fillStyle = cold ? "#41eede" : "#ff8404";
  ctx.shadowColor = ctx.fillStyle;
  ctx.shadowBlur = 10;
  ctx.fill(new Path2D("M0 15Q-18 12 -11 -8L-6 -1Q-7 -16 5 -23Q2 -15 10 -7Q21 12 0 15"));
  ctx.fillStyle = "#ffffd7";
  ctx.fill(new Path2D("M0 14Q-10 12 -3 2L1 -10Q11 9 0 14"));
  ctx.restore();
  specks(ctx, point, 185, cold);
}

// Two canvases. Only the torch-sized patch is repainted during a drag.
export function illuminate(image: HTMLImageElement, map: Ink, torch: Ink) {
  const drawing = texture(image);
  function paintMap(open: boolean) {
    map.fillStyle = "#565655";
    map.fillRect(0, 0, drawing.width, drawing.height);
    for (const lamp of lamps) light(map, lamp, 255);
    light(map, gate, open ? 430 : 340, true);
    if (open) for (const beacon of beacons) light(map, beacon, 136, true);
    map.globalCompositeOperation = "multiply";
    map.drawImage(drawing, 0, 0);
    map.globalCompositeOperation = "lighter";
    for (const lamp of lamps) brazier(map, lamp, false);
    if (open) for (const beacon of beacons) brazier(map, beacon, true);
    bloom(map, gate, 230, ["#13adac", "#03534c", "#001912", "#000"]);
    specks(map, gate, 215, true);
    map.globalCompositeOperation = "source-over";
  }

  function paintTorch(point: Point, open: boolean) {
    const radius = torch.canvas.width / 2;
    torch.save();
    torch.fillStyle = "black";
    torch.fillRect(0, 0, radius * 2, radius * 2);
    torch.translate(radius - point.x, radius - point.y);
    light(torch, point, radius, open);
    torch.globalCompositeOperation = "multiply";
    torch.drawImage(drawing, 0, 0);
    torch.globalCompositeOperation = "lighter";
    bloom(torch, point, radius, open
      ? ["#49ffec", "#035951", "#002320", "#000f0f", "#000"]
      : ["#ffbd52", "#b75c0b", "#572707", "#1d0c03", "#000"]);
    specks(torch, point, radius, open);
    if (open) {
      // The portal already lights this chamber. Avoid doubling its brightness.
      torch.globalCompositeOperation = "source-over";
      bloom(torch, gate, 230, ["#000e", "#000c", "#0007", "#0000"]);
    }
    torch.restore();
  }

  return { paintMap, paintTorch };
}
