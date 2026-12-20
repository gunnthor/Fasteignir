// Site navigation, shared by the header menus and the footer.
export type NavLink = { href: string; label: string; note: string };
export type NavItem =
  | { href: string; label: string }
  | { label: string; id: string; links: NavLink[] };
export const NAV: NavItem[] = [
  { href: "/", label: "Kort" },
  {
    label: "Til sölu",
    id: "til-solu",
    links: [
      {
        href: "/eignaleit",
        label: "Eignaleit",
        note: "Auglýstar eignir, ásett verð borið saman við miðgildi",
      },
      {
        href: "/auglysingar",
        label: "Auglýsingasafn",
        note: "Ítarleg leit með verðsögu og dögum á markaði",
      },
      {
        href: "/til-solu",
        label: "Vöktunarkort",
        note: "Teiknaðu svæði og vaktaðu nýjar auglýsingar",
      },
      {
        href: "/eignavakt",
        label: "Eignavakt",
        note: "Tölvupóstur þegar ný eign birtist á þínu svæði",
      },
    ],
  },
  {
    label: "Markaðurinn",
    id: "markadur",
    links: [
      {
        href: "/markadur",
        label: "Markaðsyfirlit",
        note: "Verðþróun, verðdreifing og fjöldi sala",
      },
      {
        href: "/samanburdur",
        label: "Bera saman svæði",
        note: "Tvö svæði hlið við hlið með sömu síum",
      },
      {
        href: "/svaedi",
        label: "Svæðasíður",
        note: "Sveitarfélög, borgarhlutar og póstnúmer",
      },
      {
        href: "/samsetning",
        label: "Samsetning sölu",
        note: "Hvað seldist, ekki aðeins á hvaða verði",
      },
      {
        href: "/nyskrad",
        label: "Nýskráðar sölur",
        note: "Nýjustu færslur og þinglýsingartími",
      },
    ],
  },
  {
    label: "Eignir",
    id: "eignir",
    links: [
      {
        href: "/kaupgeta",
        label: "Hvað fæ ég fyrir peninginn?",
        note: "Hvar eignir hafa selst innan verðbils",
      },
      {
        href: "/eign",
        label: "Sölusaga eignar",
        note: "Fyrri kaupsamningar tiltekinnar íbúðar",
      },
      {
        href: "/vidhald",
        label: "Viðhaldsáætlun",
        note: "Kostnaður næstu 20 ár og skipting milli íbúða",
      },
    ],
  },
  { href: "/verdmat", label: "Verðmat" },
  { href: "/um-gognin", label: "Um gögnin" },
];
// Detail pages belong to their listing page's section.
export function isCurrent(href: string, path: string) {
  return href === "/"
    ? path === "/"
    : path === href || path.startsWith(`${href}/`);
}
