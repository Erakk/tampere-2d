// Small vector sprites drawn in world units (metres). The context must already be scaled to metres.
import { SHADOW, shade } from './style.js';

export const CAR_COLOURS = ['#c9cdd2', '#e8e9ea', '#2c2f36', '#8f959c', '#9c2f2a', '#2f4f7a', '#54585e', '#b9bcc0', '#3f6b52', '#c7a24a', '#6f3a34', '#1f2a44', '#d8d4c8', '#7c8a94'];

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

// Car centred on (x, y), heading angle in radians (0 = east). Body colour as hex.
export function drawCar(ctx, x, y, angle, colour, len = 4.4, wid = 1.82, lights = 0, shadow = true) {
  if (shadow) {
    ctx.save();
    ctx.translate(x + SHADOW.x * 0.9, y + SHADOW.y * 0.9);
    ctx.rotate(angle);
    ctx.fillStyle = 'rgba(12,16,34,0.30)';
    rr(ctx, -len / 2, -wid / 2, len, wid, 0.5);
    ctx.fill();
    ctx.restore();
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const hl = len / 2;
  const hw = wid / 2;
  // tyres
  ctx.fillStyle = '#1c1d20';
  for (const sx of [-0.31, 0.3])
    for (const sy of [-1, 1]) {
      ctx.fillRect(sx * len - 0.36, sy * hw - (sy > 0 ? 0.12 : 0.1), 0.72, 0.22);
    }
  // body
  ctx.fillStyle = colour;
  rr(ctx, -hl, -hw, len, wid, [0.42, 0.62, 0.62, 0.42]);
  ctx.fill();
  ctx.lineWidth = 0.07;
  ctx.strokeStyle = shade(colour, 0.6);
  ctx.stroke();
  // bonnet highlight
  ctx.fillStyle = shade(colour, 1.14);
  rr(ctx, hl * 0.3, -hw + 0.2, hl * 0.58, wid - 0.4, 0.3);
  ctx.fill();
  // glass
  ctx.fillStyle = '#232c38';
  rr(ctx, -hl * 0.62, -hw + 0.16, len * 0.56, wid - 0.32, 0.34);
  ctx.fill();
  ctx.fillStyle = 'rgba(150,190,220,0.35)';
  rr(ctx, hl * 0.26, -hw + 0.24, 0.3, wid - 0.48, 0.12);
  ctx.fill();
  // roof
  ctx.fillStyle = shade(colour, 1.06);
  rr(ctx, -hl * 0.42, -hw + 0.27, len * 0.33, wid - 0.54, 0.24);
  ctx.fill();
  ctx.strokeStyle = shade(colour, 0.72);
  ctx.lineWidth = 0.05;
  ctx.stroke();
  // lights
  ctx.fillStyle = lights ? '#fff6c8' : '#f4f1dc';
  ctx.fillRect(hl - 0.14, -hw + 0.14, 0.12, 0.34);
  ctx.fillRect(hl - 0.14, hw - 0.48, 0.12, 0.34);
  ctx.fillStyle = lights === 2 ? '#ff3b2f' : '#a3231c';
  ctx.fillRect(-hl + 0.02, -hw + 0.14, 0.1, 0.36);
  ctx.fillRect(-hl + 0.02, hw - 0.5, 0.1, 0.36);
  ctx.restore();
}

// Person seen from above, centred on (x, y), facing angle. phase animates the walk cycle.
export function drawPerson(ctx, x, y, angle, phase = 0, moving = false, shirt = '#c8402f', hair = '#3b2a1e', trousers = '#2f3a52') {
  ctx.save();
  ctx.translate(x + 0.16, y - 0.14);
  ctx.fillStyle = 'rgba(12,16,34,0.28)';
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.3, 0.24, 0, 0, 6.3);
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const sw = moving ? Math.sin(phase) : 0;
  // feet
  ctx.fillStyle = '#22242a';
  ctx.beginPath();
  ctx.ellipse(0.2 * sw, -0.1, 0.13, 0.065, 0, 0, 6.3);
  ctx.ellipse(-0.2 * sw, 0.1, 0.13, 0.065, 0, 0, 6.3);
  ctx.fill();
  // legs hint
  ctx.fillStyle = trousers;
  ctx.beginPath();
  ctx.ellipse(0.1 * sw, -0.1, 0.1, 0.07, 0, 0, 6.3);
  ctx.ellipse(-0.1 * sw, 0.1, 0.1, 0.07, 0, 0, 6.3);
  ctx.fill();
  // arms
  ctx.fillStyle = shade(shirt, 0.85);
  ctx.beginPath();
  ctx.ellipse(-0.14 * sw, -0.25, 0.1, 0.06, 0, 0, 6.3);
  ctx.ellipse(0.14 * sw, 0.25, 0.1, 0.06, 0, 0, 6.3);
  ctx.fill();
  // shoulders
  ctx.fillStyle = shirt;
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.15, 0.26, 0, 0, 6.3);
  ctx.fill();
  ctx.lineWidth = 0.03;
  ctx.strokeStyle = shade(shirt, 0.6);
  ctx.stroke();
  // head
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.arc(0.02, 0, 0.115, 0, 6.3);
  ctx.fill();
  ctx.fillStyle = '#e2b996';
  ctx.beginPath();
  ctx.arc(0.075, 0, 0.06, -1.2, 1.2);
  ctx.fill();
  ctx.restore();
}

// City bus (Tampere's blue Nysse livery by default).
export function drawBus(ctx, x, y, angle, colour = '#1d5fae', len = 12, wid = 2.55, braking = false, shadow = true) {
  if (shadow) {
    ctx.save();
    ctx.translate(x + SHADOW.x * 1.6, y + SHADOW.y * 1.6);
    ctx.rotate(angle);
    ctx.fillStyle = 'rgba(12,16,34,0.30)';
    rr(ctx, -len / 2, -wid / 2, len, wid, 0.4);
    ctx.fill();
    ctx.restore();
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const hl = len / 2;
  const hw = wid / 2;
  ctx.fillStyle = colour;
  rr(ctx, -hl, -hw, len, wid, [0.3, 0.55, 0.55, 0.3]);
  ctx.fill();
  ctx.lineWidth = 0.08;
  ctx.strokeStyle = shade(colour, 0.6);
  ctx.stroke();
  // roof
  ctx.fillStyle = shade(colour, 1.16);
  rr(ctx, -hl + 0.5, -hw + 0.32, len - 1.6, wid - 0.64, 0.25);
  ctx.fill();
  // roof hatches and air-conditioning units
  ctx.fillStyle = 'rgba(235,238,242,0.85)';
  ctx.fillRect(-hl * 0.6, -0.55, 1.5, 1.1);
  ctx.fillRect(hl * 0.1, -0.55, 2.2, 1.1);
  ctx.fillStyle = 'rgba(20,26,36,0.35)';
  ctx.fillRect(-hl * 0.1, -0.4, 0.8, 0.8);
  // windscreen
  ctx.fillStyle = '#1f2833';
  rr(ctx, hl - 0.75, -hw + 0.18, 0.55, wid - 0.36, 0.15);
  ctx.fill();
  ctx.fillStyle = '#f4f1dc';
  ctx.fillRect(hl - 0.12, -hw + 0.16, 0.1, 0.4);
  ctx.fillRect(hl - 0.12, hw - 0.56, 0.1, 0.4);
  ctx.fillStyle = braking ? '#ff3b2f' : '#a3231c';
  ctx.fillRect(-hl + 0.02, -hw + 0.16, 0.1, 0.42);
  ctx.fillRect(-hl + 0.02, hw - 0.58, 0.1, 0.42);
  ctx.restore();
}

// Box truck / delivery lorry.
export function drawTruck(ctx, x, y, angle, cab = '#c9cdd2', box = '#e6e4dc', len = 8, wid = 2.45, braking = false, shadow = true) {
  if (shadow) {
    ctx.save();
    ctx.translate(x + SHADOW.x * 1.8, y + SHADOW.y * 1.8);
    ctx.rotate(angle);
    ctx.fillStyle = 'rgba(12,16,34,0.30)';
    rr(ctx, -len / 2, -wid / 2, len, wid, 0.3);
    ctx.fill();
    ctx.restore();
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const hl = len / 2;
  const hw = wid / 2;
  // cab
  ctx.fillStyle = cab;
  rr(ctx, hl - 2.1, -hw + 0.08, 2.1, wid - 0.16, [0.2, 0.5, 0.5, 0.2]);
  ctx.fill();
  ctx.fillStyle = '#1f2833';
  rr(ctx, hl - 0.95, -hw + 0.22, 0.5, wid - 0.44, 0.12);
  ctx.fill();
  ctx.fillStyle = shade(cab, 1.1);
  ctx.fillRect(hl - 1.9, -hw + 0.3, 0.85, wid - 0.6);
  // box
  ctx.fillStyle = box;
  ctx.fillRect(-hl, -hw, len - 2.3, wid);
  ctx.lineWidth = 0.08;
  ctx.strokeStyle = shade(box, 0.62);
  ctx.strokeRect(-hl, -hw, len - 2.3, wid);
  ctx.strokeStyle = shade(box, 0.85);
  ctx.beginPath();
  for (let u = -hl + 1.2; u < hl - 2.6; u += 1.2) {
    ctx.moveTo(u, -hw);
    ctx.lineTo(u, hw);
  }
  ctx.stroke();
  ctx.fillStyle = braking ? '#ff3b2f' : '#a3231c';
  ctx.fillRect(-hl - 0.02, -hw + 0.1, 0.1, 0.4);
  ctx.fillRect(-hl - 0.02, hw - 0.5, 0.1, 0.4);
  ctx.restore();
}

// One articulated section of a tram (Tampere's brick-red Ratikka). end: 1 front, -1 rear, 0 middle.
export function drawTramSection(ctx, x, y, angle, len, wid = 2.65, end = 0, colour = '#b3312a') {
  ctx.save();
  ctx.translate(x + SHADOW.x * 2.2, y + SHADOW.y * 2.2);
  ctx.rotate(angle);
  ctx.fillStyle = 'rgba(12,16,34,0.30)';
  rr(ctx, -len / 2, -wid / 2, len, wid, 0.4);
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const hl = len / 2;
  const hw = wid / 2;
  ctx.fillStyle = colour;
  rr(ctx, -hl, -hw, len, wid, end === 1 ? [0.35, 1.1, 1.1, 0.35] : end === -1 ? [1.1, 0.35, 0.35, 1.1] : 0.35);
  ctx.fill();
  ctx.lineWidth = 0.08;
  ctx.strokeStyle = shade(colour, 0.58);
  ctx.stroke();
  // window band along both sides
  ctx.fillStyle = '#1c232d';
  ctx.fillRect(-hl + 0.7, -hw + 0.1, len - 1.4, 0.22);
  ctx.fillRect(-hl + 0.7, hw - 0.32, len - 1.4, 0.22);
  // roof deck with equipment boxes
  ctx.fillStyle = '#8f9499';
  rr(ctx, -hl + 0.9, -hw + 0.52, len - 1.8, wid - 1.04, 0.2);
  ctx.fill();
  ctx.fillStyle = '#b9bdc2';
  ctx.fillRect(-hl + 1.6, -0.5, 2.4, 1);
  ctx.fillRect(hl - 4.2, -0.5, 2.4, 1);
  if (end === 0) {
    // pantograph
    ctx.strokeStyle = '#2c2f34';
    ctx.lineWidth = 0.1;
    ctx.beginPath();
    ctx.moveTo(-0.9, -0.7);
    ctx.lineTo(0.5, 0);
    ctx.lineTo(-0.9, 0.7);
    ctx.moveTo(0.5, -0.85);
    ctx.lineTo(0.5, 0.85);
    ctx.stroke();
  }
  if (end === 1) {
    ctx.fillStyle = '#1c232d';
    rr(ctx, hl - 1.25, -hw + 0.3, 0.8, wid - 0.6, 0.3);
    ctx.fill();
    ctx.fillStyle = '#fff6c8';
    ctx.fillRect(hl - 0.2, -hw + 0.5, 0.12, 0.3);
    ctx.fillRect(hl - 0.2, hw - 0.8, 0.12, 0.3);
  } else if (end === -1) {
    ctx.fillStyle = '#1c232d';
    rr(ctx, -hl + 0.45, -hw + 0.3, 0.8, wid - 0.6, 0.3);
    ctx.fill();
    ctx.fillStyle = '#a3231c';
    ctx.fillRect(-hl + 0.08, -hw + 0.5, 0.12, 0.3);
    ctx.fillRect(-hl + 0.08, hw - 0.8, 0.12, 0.3);
  }
  ctx.restore();
}
