// ============================================================================
// _shared/beurtenkaart-pdf.ts — afdrukbare beurtenkaart (PDF, A4)
// ============================================================================
// Bovenaan een kaart om uit te knippen met één vakje per beurt (datum +
// paraaf). Het officiële saldo wordt digitaal bijgehouden; deze kaart is
// voor het eigen overzicht van de klant.
// ============================================================================

import { PDFDocument, PDFFont, rgb, StandardFonts } from "npm:pdf-lib@1.17.1";

export type BeurtenkaartPdfInput = {
    name: string;
    email: string;
    type: number;          // 5 of 10
    amount: number;
    purchasedAt: string;   // ISO-datum
    cardNumber: string;    // korte referentie
};

// Standaardfonts kennen enkel WinAnsi: vervang wat ze niet kunnen tonen.
function safe(s: unknown): string {
    return String(s ?? "")
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/[^\x20-\x7E\u00A0-\u00FF\u20AC\u2013\u2014]/g, "");
}

function fit(t: string, font: PDFFont, size: number, max: number): string {
    let s = safe(t);
    if (font.widthOfTextAtSize(s, size) <= max) return s;
    while (s.length > 1 && font.widthOfTextAtSize(s + "...", size) > max) s = s.slice(0, -1);
    return s + "...";
}

function dateNl(iso: string): string {
    const [y, m, d] = String(iso).slice(0, 10).split("-");
    return d ? `${d}/${m}/${y}` : "";
}

// Dezelfde afbeelding als op de website (beurtenkaart5.jpeg / beurtenkaart10.jpeg).
const BASE_URL = (Deno.env.get("BASE_URL") ?? "https://jufvalerie.be").replace(/\/+$/, "");
const imageCache = new Map<number, Uint8Array>();

async function loadCardImage(type: number): Promise<Uint8Array | null> {
    if (imageCache.has(type)) return imageCache.get(type)!;
    try {
        const res = await fetch(`${BASE_URL}/beurtenkaart${type}.jpeg`, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("geen JPEG");
        imageCache.set(type, bytes);
        return bytes;
    } catch (err) {
        console.error("Afbeelding beurtenkaart ophalen mislukt, getekende kaart wordt gebruikt:", err);
        return null;
    }
}

export async function renderBeurtenkaartPdf(input: BeurtenkaartPdfInput): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    doc.setTitle(`${input.type}-beurtenkaart Kleine Wonderwereld`);
    doc.setAuthor("Kleine Wonderwereld");

    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const accent = rgb(0.894, 0.337, 0.431);   // #e4566e
    const soft = rgb(1, 0.95, 0.955);
    const green = rgb(0.36, 0.55, 0.36);
    const grey = rgb(0.4, 0.4, 0.4);
    const black = rgb(0.12, 0.16, 0.12);

    const page = doc.addPage([595.28, 841.89]);
    const W = 595.28;

    const text = (t: string, x: number, y: number, size: number, f = font, color = black) =>
        page.drawText(safe(t), { x, y, size, font: f, color });
    const center = (t: string, cx: number, y: number, size: number, f = font, color = black) =>
        text(t, cx - f.widthOfTextAtSize(safe(t), size) / 2, y, size, f, color);

    // ---- Kaart: foto van de website (fallback: getekende kaart) ------------
    const cardW = 495, cardX = (W - cardW) / 2;
    const cardTop = 800;
    let cardY: number;

    const imgBytes = await loadCardImage(input.type);
    if (imgBytes) {
        const img = await doc.embedJpg(imgBytes);
        const imgH = cardW * (img.height / img.width);
        const infoH = 46;
        cardY = cardTop - imgH - infoH;

        page.drawRectangle({
            x: cardX - 8, y: cardY - 8, width: cardW + 16, height: imgH + infoH + 16,
            borderColor: grey, borderWidth: 0.6, borderDashArray: [4, 3],
        });
        text("knip hier", cardX - 6, cardY - 20, 7, font, grey);

        page.drawImage(img, { x: cardX, y: cardTop - imgH, width: cardW, height: imgH });

        // naam/e-mail/kaartnummer onder de foto
        page.drawRectangle({ x: cardX, y: cardY, width: cardW, height: infoH, color: soft });
        const half = cardW / 2 - 20;
        text("Naam", cardX + 14, cardY + 28, 8, bold, grey);
        text(fit(input.name, font, 11, half - 50), cardX + 64, cardY + 28, 11);
        text("E-mail", cardX + 14, cardY + 11, 8, bold, grey);
        text(fit(input.email, font, 10, half + 60), cardX + 64, cardY + 11, 10);
        const nr = `Kaartnr. ${input.cardNumber}`;
        text(nr, cardX + cardW - 14 - font.widthOfTextAtSize(nr, 9), cardY + 28, 9, font, grey);
        const dt = `Aangekocht ${dateNl(input.purchasedAt)}`;
        text(dt, cardX + cardW - 14 - font.widthOfTextAtSize(dt, 9), cardY + 11, 9, font, grey);
    } else {
    const rows = Math.ceil(input.type / 5);
    const cell = 82, gap = 11;
    const gridH = rows * cell + (rows - 1) * gap;
    const cardH = 190 + gridH;
    cardY = cardTop - cardH;

    // knipkader
    page.drawRectangle({
        x: cardX - 8, y: cardY - 8, width: cardW + 16, height: cardH + 16,
        borderColor: grey, borderWidth: 0.6, borderDashArray: [4, 3],
    });
    text("knip hier", cardX - 6, cardY - 20, 7, font, grey);

    page.drawRectangle({
        x: cardX, y: cardY, width: cardW, height: cardH,
        color: soft, borderColor: accent, borderWidth: 2,
    });
    // kopband
    page.drawRectangle({ x: cardX, y: cardTop - 58, width: cardW, height: 58, color: accent });
    text("Kleine Wonderwereld", cardX + 20, cardTop - 28, 18, bold, rgb(1, 1, 1));
    text("Speelatelier met juf Valerie", cardX + 20, cardTop - 45, 10, font, rgb(1, 1, 1));
    const title = `${input.type}-BEURTENKAART`;
    text(title, cardX + cardW - 20 - bold.widthOfTextAtSize(title, 17), cardTop - 36, 17, bold, rgb(1, 1, 1));

    // gegevens
    let y = cardTop - 82;
    const labelX = cardX + 20, valueX = cardX + 110, colW = cardW - 130;
    const row = (label: string, value: string) => {
        text(label, labelX, y, 9, bold, grey);
        text(fit(value, font, 11, colW), valueX, y, 11);
        y -= 17;
    };
    row("Naam", input.name);
    row("E-mail", input.email);
    row("Aangekocht", `${dateNl(input.purchasedAt)}  -  online betaald`);
    row("Kaartnummer", input.cardNumber);

    // vakjes
    y -= 10;
    const gridW = 5 * cell + 4 * gap;
    const gx = cardX + (cardW - gridW) / 2;
    for (let i = 0; i < input.type; i++) {
        const r = Math.floor(i / 5), c = i % 5;
        const x = gx + c * (cell + gap);
        const top = y - r * (cell + gap);
        page.drawRectangle({
            x, y: top - cell, width: cell, height: cell,
            color: rgb(1, 1, 1), borderColor: accent, borderWidth: 1.2,
        });
        page.drawCircle({ x: x + 16, y: top - 16, size: 11, color: accent });
        center(String(i + 1), x + 16, top - 20, 11, bold, rgb(1, 1, 1));
        page.drawLine({ start: { x: x + 8, y: top - 52 }, end: { x: x + cell - 8, y: top - 52 }, thickness: 0.5, color: grey });
        center("datum", x + cell / 2, top - 61, 7, font, grey);
        page.drawLine({ start: { x: x + 8, y: top - 70 }, end: { x: x + cell - 8, y: top - 70 }, thickness: 0.5, color: grey });
        center("paraaf", x + cell / 2, top - 79, 7, font, grey);
    }

    text(
        `1 beurt = 1 kind per speelsessie  -  www.jufvalerie.be`,
        cardX + 20, cardY + 14, 8, font, grey,
    );
    } // einde fallback-kaart

    // ---- Uitleg onder de kaart ---------------------------------------------
    let ty = cardY - 55;
    text("Zo gebruik je je beurtenkaart", 50, ty, 14, bold, green);
    ty -= 22;
    const lines = [
        `- Schrijf in via www.jufvalerie.be en kies "Ik heb een beurtenkaart".`,
        `- Gebruik daarbij altijd hetzelfde e-mailadres: ${input.email}`,
        "- Per ingeschreven kindje wordt 1 beurt afgeboekt.",
        "- Neem deze kaart gerust mee: juf Valerie kruist per beurt een vakje af.",
        "- Je beurten worden ook digitaal bijgehouden. Ben je de kaart kwijt,",
        "  dan verlies je dus geen beurten.",
        "- Had je al een beurtenkaart? Dan zijn deze beurten bij je saldo opgeteld.",
    ];
    for (const l of lines) {
        text(fit(l, font, 10.5, 495), 50, ty, 10.5);
        ty -= 16;
    }
    ty -= 10;
    text(
        `Betaald: EUR ${input.amount.toFixed(2).replace(".", ",")} via Mollie op ${dateNl(input.purchasedAt)}.`,
        50, ty, 9, font, grey,
    );

    return await doc.save();
}
