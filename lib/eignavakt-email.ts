// Icelandic email templates for Eignavakt. Plain text plus minimal inline-styled
// HTML; every interpolated value is escaped.
import { escapeHtml as h } from "./mailer";
import { formatDistance } from "./geo";
import { TYPE_LABEL, addressLine, type Listing } from "./listing-types";

export { addressLine };
import type { WatchArea } from "./watch";

const mkr = (n: number | null) =>
  n === null
    ? "Ekki gefið upp"
    : `${(n / 1e6)
        .toFixed(1)
        .replace(".", ",")
        .replace(/\B(?=(\d{3})+(?!\d))/g, ".")} m.kr.`;
const n0 = (n: number | null, unit: string) =>
  n === null ? "Ekki gefið upp" : `${String(n).replace(".", ",")}${unit}`;

const layout = (title: string, body: string, footer: string) => `<!doctype html>
<html lang="is"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${h(title)}</title></head>
<body style="margin:0;background:#f3f5f1;font-family:Arial,Helvetica,sans-serif;color:#223a33">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
<p style="font-weight:bold;font-size:18px;margin:0 0 16px">Fasteign · Eignavakt</p>
<div style="background:#fff;border:1px solid #e5eae5;border-radius:12px;padding:20px">${body}</div>
<p style="font-size:12px;line-height:1.6;color:#53665d;margin-top:16px">${footer}</p>
</div></body></html>`;

const button = (href: string, label: string) =>
  `<p style="margin:18px 0"><a href="${h(href)}" style="display:inline-block;background:#2e715c;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:bold">${h(label)}</a></p>`;

export function verificationEmail(link: string, areas: WatchArea[]) {
  const names = areas.map((a) => a.name).join(", ");
  const text = `Staðfestu eignavaktina þína

Smelltu á hlekkinn til að staðfesta netfangið og virkja vöktun á: ${names}

${link}

Hlekkurinn gildir í 48 klukkustundir. Ef þú baðst ekki um þetta máttu hunsa póstinn; engin vöktun hefst án staðfestingar.

Fasteign · fasteign.gunnthor.is`;
  const html = layout(
    "Staðfestu eignavaktina",
    `<h1 style="font-size:20px;margin:0 0 10px">Staðfestu eignavaktina þína</h1>
<p>Staðfestu netfangið til að virkja vöktun á: <strong>${h(names)}</strong>.</p>
${button(link, "Staðfesta og virkja vöktun")}
<p style="font-size:13px;color:#53665d">Hlekkurinn gildir í 48 klukkustundir.</p>`,
    "Ef þú baðst ekki um þetta máttu hunsa póstinn; engin vöktun hefst án staðfestingar.",
  );
  return { subject: "Staðfestu eignavaktina þína", text, html };
}

export function manageLinkEmail(link: string, activated: boolean) {
  const title = activated
    ? "Eignavaktin þín er virk"
    : "Hlekkur á eignavaktina þína";
  const intro = activated
    ? "Netfangið er staðfest og vöktun er hafin. Þú færð póst þegar ný eign sem passar við svæðin þín og síurnar birtist í auglýsingum."
    : "Hér er hlekkur til að skoða, breyta, gera hlé á eða afskrá eignavaktina þína.";
  const text = `${title}

${intro}

Stjórna eignavaktinni: ${link}

Geymdu þennan póst. Hlekkurinn veitir aðgang að vaktarsvæðunum þínum; ekki deila honum.`;
  const html = layout(
    title,
    `<h1 style="font-size:20px;margin:0 0 10px">${h(title)}</h1><p>${h(intro)}</p>${button(link, "Stjórna eignavaktinni")}`,
    "Geymdu þennan póst. Hlekkurinn veitir aðgang að vaktarsvæðunum þínum; ekki deila honum.",
  );
  return { subject: title, text, html };
}

export type AlertItem = {
  listing: Listing;
  areas: WatchArea[];
  providerName: string;
};

export function alertEmail(
  items: AlertItem[],
  links: { site: string; manage: string; unsubscribe: string },
  digest: boolean,
) {
  const first = items[0];
  const subject =
    items.length === 1
      ? `Ný eign á vaktarsvæðinu ${first.areas[0].name}: ${[first.listing.address.street, first.listing.address.number].filter(Boolean).join(" ")}`
      : `${items.length} nýjar eignir á vaktarsvæðum þínum`;
  const heading = digest
    ? "Daglegt yfirlit eignavaktar"
    : items.length === 1
      ? `Ný eign á vaktarsvæðinu ${first.areas[0].name}`
      : `${items.length} nýjar eignir á vaktarsvæðum þínum`;
  const rows = items.map(({ listing: l, areas, providerName }) => {
    const detail = `${links.site}/til-solu?eign=${encodeURIComponent(l.key)}`;
    const facts: [string, string][] = [
      ["Heimilisfang", addressLine(l)],
      ["Ásett verð", mkr(l.price)],
      ["Tegund", l.type ? TYPE_LABEL[l.type] : "Ekki gefið upp"],
      ["Stærð", n0(l.size, " m²")],
      ["Herbergi", n0(l.rooms, "")],
      ["Heimild", providerName],
      [
        "Vaktarsvæði",
        areas
          .map((a) =>
            a.geometry.kind === "circle"
              ? `${a.name} (hringur, ${formatDistance(a.geometry.radius)})`
              : a.name,
          )
          .join(", "),
      ],
    ];
    return { l, detail, facts };
  });
  const text = `${heading}

${rows
  .map(
    ({ l, detail, facts }) =>
      `${facts.map(([k, v]) => `${k}: ${v}`).join("\n")}
Skoða auglýsingu: ${l.url}
Á korti Fasteignar: ${detail}`,
  )
  .join("\n\n")}

Ásett verð er verð seljanda í auglýsingu, ekki kaupverð. Staða eignar getur hafa breyst síðan hún sást fyrst.

Stjórna eignavaktinni: ${links.manage}
Afskrá: ${links.unsubscribe}`;
  const html = layout(
    subject,
    `<h1 style="font-size:20px;margin:0 0 6px">${h(heading)}</h1>
<p style="margin:0 0 12px;color:#53665d">Eignir sem birtust í auglýsingum innan vaktarsvæða þinna og passa við síurnar.</p>
${rows
  .map(
    ({
      l,
      detail,
      facts,
    }) => `<div style="border-top:1px solid #e5eae5;padding:14px 0">
<table role="presentation" style="border-collapse:collapse;font-size:14px;line-height:1.6">${facts
      .map(
        ([k, v]) =>
          `<tr><td style="color:#53665d;padding-right:12px;vertical-align:top">${h(k)}</td><td>${k === "Ásett verð" ? `<strong>${h(v)}</strong>` : h(v)}</td></tr>`,
      )
      .join("")}</table>
<p style="margin:10px 0 0"><a href="${h(l.url)}" style="color:#2e715c;font-weight:bold">Skoða auglýsingu</a> · <a href="${h(detail)}" style="color:#2e715c">Á korti Fasteignar</a></p></div>`,
  )
  .join("")}
<p style="font-size:12px;color:#53665d;margin-top:14px">Ásett verð er verð seljanda í auglýsingu, ekki kaupverð. Staða eignar getur hafa breyst síðan hún sást fyrst.</p>`,
    `<a href="${h(links.manage)}" style="color:#2e715c">Stjórna eignavaktinni</a> · <a href="${h(links.unsubscribe)}" style="color:#2e715c">Afskrá</a>`,
  );
  return { subject, text, html };
}
