import type { Metadata } from "next";
import Link from "next/link";
import { LinkRequestForm } from "@/components/eignavakt-client";
export const metadata: Metadata = {
  title: "Eignavakt",
  description:
    "Teiknaðu svæði á korti, veldu síur og fáðu tölvupóst þegar ný eign sem passar birtist í auglýsingum.",
};
export default function EignavaktPage() {
  return (
    <main id="main" className="insight-page ev-page">
      <span className="eyebrow">EIGNAVAKT</span>
      <h1>Fáðu að vita þegar ný eign birtist þar sem þú vilt búa</h1>
      <p className="intro">
        Teiknaðu hring eða svæði utan um hverfi, veldu hvers konar eign þú
        leitar að og staðfestu netfangið. Þú færð tölvupóst þegar ný eign sem
        passar birtist í auglýsingum.
      </p>
      <p>
        <Link className="primary-link ev-cta" href="/til-solu">
          Teikna vaktarsvæði á korti
        </Link>
      </p>

      <section className="ev-card panel" aria-labelledby="ev-how">
        <h2 id="ev-how">Svona virkar þetta</h2>
        <ol className="watch-steps">
          <li>
            <strong>Teiknaðu svæði.</strong> Hringur er fljótlegastur; „Teikna
            svæði“ leyfir nákvæma afmörkun. Allt að 10 svæði, hvert með sínar
            síur.
          </li>
          <li>
            <strong>Vistaðu og staðfestu.</strong> Sláðu inn netfang og smelltu
            á hlekkinn sem við sendum. Ekkert er vaktað fyrr en netfangið er
            staðfest.
          </li>
          <li>
            <strong>Fáðu tilkynningar.</strong> Þegar eign sem passar birtist í
            fyrsta sinn innan svæðis færðu póst, strax eða í daglegu yfirliti.
            Eignir sem voru þegar á markaði þegar vöktun hófst sjást á kortinu
            en kalla ekki á tilkynningu.
          </li>
        </ol>
      </section>

      <section className="ev-card panel" aria-labelledby="ev-data">
        <h2 id="ev-data">Hvaðan koma auglýsingarnar?</h2>
        <p>
          Fasteign birtir aðeins auglýsingar frá veitum sem hafa veitt skriflegt
          leyfi til birtingar, geymslu og tilkynninga. Við söfnum ekki gögnum af
          auglýsingavefjum án leyfis. Á meðan samningur um aðgang er ekki í höfn
          eru engar auglýsingar á kortinu og tilkynningar eru ekki sendar.
        </p>
        <p>
          Ásett verð er verð seljanda í auglýsingu og er alltaf aðskilið frá
          þinglýstu kaupverði og verðmati Fasteignar. Við tilgreinum heimild
          hverrar auglýsingar og hvenær hún var síðast staðfest. Auglýst eign er
          ekki endilega óseld; eign sem hverfur úr auglýsingum er merkt „Ekki
          lengur auglýst“, aldrei „seld“ nema auglýsandinn segi það.
        </p>
      </section>

      <section className="ev-card panel" aria-labelledby="ev-privacy">
        <h2 id="ev-privacy">Persónuvernd</h2>
        <p>
          Við geymum aðeins netfangið, vaktarsvæðin, síurnar og hvaða eignir
          hafa verið tilkynntar, eingöngu til að senda tilkynningarnar. Ekkert
          er notað í öðrum tilgangi eða afhent öðrum. Hlekkir til að stjórna
          vaktinni eru persónulegir; ef þú biður um nýjan hlekk hætta eldri
          hlekkir að virka. Við afskráningu er öllu eytt.
        </p>
      </section>

      <section className="ev-card panel" aria-labelledby="ev-link">
        <h2 id="ev-link">Týndirðu hlekknum?</h2>
        <p className="micro">
          Við sendum nýjan hlekk til að skoða, breyta eða afskrá eignavaktina.
        </p>
        <LinkRequestForm />
        <p className="micro">
          <Link className="inline-link" href="/eignavakt/stjorna">
            Opna mína eignavakt á þessu tæki
          </Link>
        </p>
      </section>
    </main>
  );
}
