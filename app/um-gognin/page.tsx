export const metadata = { title: "Um gögnin og aðferðafræði" };
export default function About() {
  return (
    <main id="main" className="reading-page">
      <span className="eyebrow">OPIN GÖGN · SKÝRAR FORSENDUR</span>
      <h1>
        Raunveruleg viðskipti.
        <br />
        Með fyrirvara um raunveruleikann.
      </h1>
      <p>
        Fasteign hjálpar þér að skoða þinglýst kaupverð íbúða á
        höfuðborgarsvæðinu. Allar verðtölur byggja á Kaupskrá HMS. Vefurinn er
        sjálfstætt verkefni og er ekki á vegum HMS eða Reykjavíkurborgar.
      </p>
      <h2>Hvaðan koma gögnin?</h2>
      <p>
        Byggir á upplýsingum frá{" "}
        <a href="https://hms.is/gogn-og-maelabord/grunngogntilnidurhals/kaupskra-fasteigna">
          HMS — Kaupskrá fasteigna
        </a>
        . Skráin er uppfærð daglega og getur breyst aftur í tímann. Þinglýsing
        getur komið nokkru eftir undirritun; nýjustu mánuðirnir eru því
        ófullkomnir.
      </p>
      <p>
        Staðsetningar eru tengdar með heitinúmeri úr{" "}
        <a href="https://hms.is/gogn-og-maelabord/grunngogntilnidurhals/stadfangaskra">
          Staðfangaskrá HMS
        </a>
        . Kort og borgarhlutamörk:{" "}
        <a href="https://reykjavik.is/landupplysingar">
          Reykjavíkurborg / LUKR
        </a>
        . Bakgrunnskort:{" "}
        <a href="https://www.openstreetmap.org/copyright">
          OpenStreetMap contributors
        </a>
        .
      </p>
      <p>
        Íbúðir í Reykjavík sem ekki hafa verið seldar frá 2006, og eru því ekki
        í kaupskránni, koma úr fasteignaskrá Reykjavíkurborgar (
        <a href="https://reykjavik.is/landupplysingar">
          Landupplýsingakerfi Reykjavíkur, LUKR
        </a>
        ): stærð, herbergi, byggingarár, fasteignamat og brunabótamat. Sölutölur
        vefsins byggja ekki á þeim, en verðmat slíkra íbúða gerir það.
      </p>
      <h2>Hvaða sölur teljast með?</h2>
      <ul>
        <li>
          Íbúðir í fjölbýli og sérbýli í Reykjavík, Kópavogi, Hafnarfirði,
          Garðabæ, Mosfellsbæ, Seltjarnarnesi og Kjósarhreppi.
        </li>
        <li>
          Samningar sem HMS merkir ekki ónothæfa og eignir sem eru skráðar
          fullbúnar. Óþekkt gildi eru ekki talin staðfest.
        </li>
        <li>
          Jákvætt kaupverð og flatarmál og gild dagsetning. Viðskipti með fleiri
          færslur á sama skjali eru undanskilin til að forðast tvítalningu og
          óljóst verð á eign.
        </li>
        <li>
          Sé sama sala (sama eign, dagsetning og verð) skráð tvisvar undir
          ólíkum skjalanúmerum er aðeins fyrsta skráningin talin.
        </li>
        <li>
          Öfgagildi fermetraverðs eru greind innan sveitarfélags, árs og
          tegundar með ytri fjórðungamörkum á log-kvarða. Úrtök undir 30 sölum
          eru ekki skorin með þeirri reglu.
        </li>
      </ul>
      <p>
        Ónothæfir samningar geta meðal annars verið milli skyldra, hlutakaup eða
        sala margra eigna. Þeir eru varðveittir í frumgögnum og úttektarskrá en
        hafa ekki áhrif á venjulegar verðtölur.
      </p>
      <h2>Hvernig reiknum við?</h2>
      <p>
        Fermetraverð er kaupverð deilt með skráðu einingarflatarmáli. Miðgildi
        er miðjan í röðuðum gildum; við reiknum ekki meðaltal miðgilda svæða.
        Kaupverð er í krónum, án verðbólguleiðréttingar. Fjárhæðir frumskrár eru
        túlkaðar í þúsundum króna og margfaldaðar með 1.000; eigindalýsing HMS
        tilgreinir ekki eininguna sérstaklega og staðfesting hennar er á lista
        fyrir opinbera útgáfu.
      </p>
      <p>
        Færri en fimm sölur: verðtölur eru faldar. Fimm til níu: viðvörun um
        fáar sölur. Verðbreyting er aðeins sýnd þegar bæði valið tímabil og
        jafnlangt fyrra tímabil hafa að minnsta kosti tíu sölur. Breytingar á
        tegundum og stærðum seldra eigna geta skýrt breytingu miðgildis; þetta
        er ekki gæðaleiðrétt vísitala.
      </p>
      <p>
        Verðgröf sýna þriggja mánaða hlaupandi miðgildi. Í hverjum mánuði eru
        teknar sölur þess mánaðar og tveggja fyrri mánaða. Glugginn getur náð
        aftur fyrir upphaf valins tímabils. Mánaðarlegur sölufjöldi er hins
        vegar eingöngu fjöldi þess mánaðar. Úrtaksstærðir eru aðgengilegar með
        gögnunum á Markaðurinn.
      </p>
      <h2>Hvað sýnir kortið?</h2>
      <p>
        Lituðu flákarnir sýna opinber póstsvæði höfuðborgarsvæðisins. Einnig má
        velja tíu borgarhluta Reykjavíkur. Byggt á gögnum frá Byggðastofnun.
        Póstsvæðamörk eru núgildandi en tölur fylgja póstnúmeri kaupsamnings.
        Póstsvæði geta náð yfir fleiri en eitt sveitarfélag. Litirnir skiptast
        eftir fimmtungum dreifingar gildra svæðistalna. Grátt merkir að gögn
        skorti til birtingar.
      </p>
      <p>
        Aðeins ein ótvíræð staðsetning með samsvarandi heitinúmeri og
        sveitarfélagi er notuð. Hnit sem þarfnast endurskoðunar eru ekki notuð.
        Opinber hnit sem ekki eru merkt yfirfarin eru auðkennd sem slík.
        Núverandi staðföng staðfesta ekki endilega sögulega staðsetningu. Engin
        hnit eru búin til eða áætluð af vefnum.
      </p>
      <p>
        Sölur án staðsetningar teljast með í sveitarfélags- og póstnúmeratölum,
        en ekki borgarhlutatölum. Val um einstakar sölur sýnir allt að 1.500
        nýjustu staðsettu sölurnar með þyrpingum; sú takmörkun hefur ekki áhrif
        á útreikning verðtalna.
      </p>
      <h2>Leit að eign fyrir verðmat</h2>
      <p>
        Leita má eftir heimilisfangi eða fastanúmeri og velja tiltekna íbúð.
        Einingarnúmer (FEPILOG) er birt óbreytt úr Kaupskrá HMS. Upplýsingar
        miðast við nýjasta skráða samning eignarinnar og geta verið úreltar.
        Yfirfarðu stærð, herbergi og byggingarár áður en þú biður um mat. Leit
        nær ekki til allra eigna og segir ekkert um núverandi eigendur. Fyrri
        sölur valinnar eignar eru ekki notaðar sem samanburður við hana sjálfa.
      </p>
      <h2>Hvað segir verðmatið?</h2>
      <p>
        Tilraunalíkanið velur allt að 50 sambærilegar sölur síðustu 24 mánaða
        (sjálfgefið) í sama póstnúmeri og af sömu tegund. Stærð þarf að vera á
        bilinu 65–150% af stærð eignarinnar. Lík stærð, herbergi, byggingarár og
        nýleg sala auka vægi. Aðeins nýjasta gjaldgenga sala hverrar eignar er
        notuð.
      </p>
      <p>
        Miðpunkturinn er vegið miðgildi fermetraverðs margfaldað með stærð.
        Bilið er 10.–90. veginn hundraðshluti sama samanburðar. Það er ekki
        staðfest spábil. Ef færri en fimm eignir eða virk úrtaksstærð undir fimm
        liggja að baki er ekkert mat birt. Gagnastuðningur er aldrei kallaður
        mikill án óháðrar sannprófunar.
      </p>
      <p>
        Með gagnagrunni er matið samsett: vegið margfeldismeðaltal verðlíkans
        (90 %) og sambærilegu salanna (10 %), bæði fyrir miðpunkt og bil.
        Verðlíkanið er slembiskógur (random forest): meðaltal 100
        ákvörðunartrjáa sem læra fermetraverð af öllum nothæfum sölum síðustu
        fimm ára á höfuðborgarsvæðinu, út frá stærð, herbergjum, byggingarári,
        tegund, staðsetningu og póstnúmeri, eftir að verðin eru færð til sama
        tíma með vísitölu íbúðaverðs. Trén eru djúp og ná því verðlagi einstakra
        húsa og gatna. Þegar fasteignamat eignarinnar er þekkt (úr
        fasteignaskrá, af auglýsingu eða slegið inn) metur annar skógur hana:
        hann lærir hve langt söluverð liggur frá því sem fasteignamatið segir,
        með matinu og hæð íbúðarinnar sem viðbótarbreytum. Fasteignamat HMS
        byggir á ítarlegri skrá en kaupskráin (staðsetningu í húsi, gæðum,
        bílskúr og geymslum) og er fært til sama verðlags með vísitölu milli
        ára. Sambærilegu sölurnar eru þá líka færðar til eftir því hvernig
        fasteignamat þeirra ber sig saman við fasteignamat eignarinnar. Líkanið
        er þjálfað aftur vikulega. Bil líkansins er 10.–90. hundraðshluti
        skekkju þess á síðustu sex mánuðum fyrir þjálfun.
      </p>
      <p>
        Í afturvirkri prófun á átta ársfjórðungum (sölur sem líkönin sáu ekki)
        var miðgildi skekkju samsetta matsins 4,4 % og 83 % matanna innan 10 %
        frá söluverði; áður (jöfn blanda án fasteignamats) 5,0 % og 78 %, og
        sambærilegar sölur einar 5,8 % og 72 %. Fyrir sérbýli fór skekkjan úr
        6,9 % í 5,8 %. Verðlíkanið eitt var lítið eitt nákvæmara (4,4 %); lítið
        vægi sambærilegra sala kostar nær ekkert, heldur matinu tengdu
        raunverulegum sölum í kring og lætur útilokanir notenda hafa áhrif.
        Aðferðirnar þrjár eru sýndar hlið við hlið og bornar saman vikulega á
        nýjustu ársfjórðungunum. Án gagnagrunns, fyrir póstnúmer sem líkanið
        þekkir ekki eða við annað tímabil en 24 mánuði er sambærilegum sölum
        einum beitt.
      </p>
      <p>
        Auglýstar eignir sem ekki tengjast skráðri eign (nýbyggingar og eignir
        sem ekki hafa selst frá 2006) eru metnar á sama hátt út frá því sem
        auglýsingin segir: stærð, herbergjum, byggingarári, fasteignamati og
        íbúðarnúmeri.
      </p>
      <p>
        Líkanið metur ekki ástand, útsýni eða endurbætur umfram það sem
        fasteignamatið nær. Það er ekki formlegt verðmat eða lánshæfismat.
      </p>
      <p>
        Við matið sést hvaða sölur réðu niðurstöðunni og hvers vegna: vægi
        hverrar sölu er margfeldi fjögurra þátta (stærð, herbergi, byggingarár,
        tími frá sölu). Sýnt er hve stór hluti vægis kemur frá sölum eldri en 12
        mánaða og frá ólíkari eignum, og hvernig miðpunktur breytist ef einni af
        tíu vægismestu sölunum er sleppt. Sviðsmyndir endurreikna sömu aðferð
        með breyttri stærð, herbergjafjölda, byggingarári eða 12, 24 eða 36
        mánaða tímabili. Þær sýna hve mikið niðurstaðan veltur á forsendum, ekki
        aukna nákvæmni, og ef of fáar sölur finnast er ekkert mat birt.
      </p>
      <p>
        Aðferðin hefur verið prófuð afturvirkt á átta ársfjórðungum: fyrir
        hverja sölu var aðeins notast við samninga sem þá höfðu verið
        þinglýstir. Niðurstöður prófunarinnar eru sýndar með matinu. Þær eru
        meðaltal yfir margar eignir og gera bilið ekki að kvörðuðu öryggisbili
        fyrir einstaka eign.
      </p>
      <h2>Dreifing verðs og hundraðshlutar</h2>
      <p>
        Á Markaðnum má sjá hvernig kaupverð eða fermetraverð dreifist innan
        valinna sía og hvar tiltekið verð lendir. Hundraðshlutar eru reiknaðir
        með línulegri brúun milli raðaðra gilda (sama aðferð og sjálfgefin er í
        R og NumPy). Staða verðs er hlutfall sala á lægra verði að viðbættum
        helmingi sala á sama verði. Miðgildi birtist frá fimm sölum, en
        hundraðshlutar, súlurit og staða verðs aðeins frá 20 sölum. Súlur eru
        jafnbreiðar með opnum endum og engin súla sýnir færri en fimm sölur.
        Viðvörun birtist þegar hópurinn blandar saman fjölbýli og sérbýli,
        stærðir eru mjög ólíkar, tímabilið er lengra en þrjú ár eða hópurinn nær
        yfir mörg hverfi. Ásett verð er aldrei notað.
      </p>
      <h2>Sölusaga eignar</h2>
      <p>
        Sölusaga sýnir alla skráða kaupsamninga íbúðar á höfuðborgarsvæðinu frá
        2006, tengda saman með fastanúmeri. Fastanúmer getur haldist þótt eign
        sé stækkuð, sameinuð eða endurskráð, svo einnig er borið saman
        einingarnúmer, skráð stærð og tegund. Sagan er merkt samfelld þegar
        þetta helst óbreytt, annars óviss. Verðbreyting er aðeins reiknuð milli
        samninga um eina eign sem HMS telur nothæfa; samningar um fleiri eignir
        eða óvenjuleg kjör eru sýndir en ekki bornir saman. Sami samningur
        skráður tvisvar er talinn einu sinni og er undanskilinn verðtölum.
      </p>
      <p>
        Fyrra söluverð er ekki fyrra verðmæti sömu eignar: endurbætur, ástand og
        kjör geta skýrt muninn. Breytingar eru í nafnverði og eru hvorki ávöxtun
        né verðvísitala.
      </p>
      <p>
        Á eignasíðunni ber grafið „Verðþróun“ söluverð eignarinnar saman við
        vísitölu íbúðaverðs á höfuðborgarsvæðinu (Hagstofa Íslands; fjölbýli
        fyrir íbúðir, sérbýli fyrir hús): línan sýnir hvert verðið frá fyrstu
        sölu hefði farið ef eignin hefði fylgt markaðnum. Aðeins samningar um
        eignina eina eru teknir með. Vísitalan er aðeins til með gagnagrunni.
      </p>
      <h2>Nýskráðar sölur og þinglýsingartími</h2>
      <p>
        Fasteign ber kaupskrána saman við fyrri niðurhöl á hverjum degi og
        skráir hvenær hver færsla sást fyrst. Sá dagur segir ekki hvenær eign
        seldist: salan miðast við undirritun kaupsamnings og þinglýsing kemur
        síðar. Færslur sem voru til þegar eftirlit hófst teljast aldrei nýjar,
        og leiðréttingar HMS á eldri færslum eru taldar sér.
      </p>
      <p>
        Biðtími frá undirritun til þinglýsingar er reiknaður eftir
        þinglýsingarmánuði. Út frá samningum sem eru eins til tveggja ára er
        metið hve stór hluti samninga er venjulega þinglýstur eftir tiltekinn
        tíma, og nýjustu mánuðir eru merktir líklega ófullgerðir. Við áætlum
        ekki hversu margar óskráðar sölur eru til. Biðtími er ekki sölutími á
        markaði.
      </p>
      <h2>Vistaðar leitir og RSS-straumar</h2>
      <p>
        Vistaðar leitir eru geymdar í vafranum þínum (localStorage), ekki á
        aðgangi eða netþjóni; þær hverfa ef vafragögnum er eytt. Síur sem ekki
        eiga lengur við eru felldar niður þegar leit er opnuð. RSS-straumur
        (Atom) fyrir leit er reiknaður á netþjóni úr síunum í slóðinni einni:
        allt að 50 nýjustu gildu kaupsamningar sem Fasteign sá fyrst í daglegri
        kaupskrá HMS síðustu 60 daga, óháð tímabilssíu. Hver færsla sýnir
        dagsetningu kaupsamnings, þinglýsingar og hvenær hún sást fyrst, og
        leiðréttingar á eldri færslum birtast ekki sem nýjar.
        Tölvupósttilkynningar eru ekki í boði.
      </p>

      <h2>Niðurhal mynda og gagna</h2>
      <p>
        Myndrit má sækja sem PNG eða SVG og töflur sem CSV. Skrárnar eru búnar
        til úr sömu samanteknu tölum og sjást á síðunni, með heiti, svæði,
        tímabili, síum, úrtaksstærð, heimild og dagsetningu gagna. Sömu reglur
        gilda: miðgildi er ekki birt undir 5 sölum og engin súla í dreifingu
        geymir 1–4 sölur. Einstakir kaupsamningar eru ekki í boði sem
        heildarniðurhal. CSV-skrár eru UTF-8 með semíkommu milli dálka og kommu
        sem tugabrot; línur sem hefjast á „#“ eru lýsigögn.
      </p>

      <h2>Samsetning seldra eigna</h2>
      <p>
        Miðgildi söluverðs getur breyst þótt verð sambærilegra eigna breytist
        lítið, ef hlutfall stórra, nýrra eða dýrra eigna meðal seldra eigna
        breytist. Samsetningarsíðan ber saman tvö tímabil eftir tegund, stærð,
        herbergjafjölda, byggingarári og svæði, og sýnir miðgildi innan hópa með
        a.m.k. 20 sölur. Hún er lýsandi: hún er ekki verðvísitala, er ekki
        leiðrétt fyrir samsetningu og metur ekki hversu stór hluti breytingar
        stafar af samsetningu.
      </p>

      <h2>Svæðasíður, íbúar og íbúðir</h2>
      <p>
        Svæðasíður ná yfir sveitarfélög, borgarhluta Reykjavíkur og póstnúmer.
        Fyrir borgarhluta Reykjavíkur eru birtir íbúa- og íbúðafjöldi úr opnum
        gögnum Reykjavíkurborgar (gagnasafnið „Hverfi“ á gagnagatt.reykjavik.is,
        eftir stjórnsýsluskiptingu). Gögnin eru aðeins notuð eftir að staðfest
        hefur verið að mörk hverfa þar séu þau sömu og borgarhlutamörkin sem
        sölur eru staðsettar eftir. Leyfi gagnasafnsins er ekki tilgreint á
        gagnagáttinni; það er opið og birt af borginni og vísað er til uppruna.
        „Skráðar sölur á 1.000 íbúðir“ er fjöldi gildra kaupsamninga á 12 heilum
        mánuðum deilt með íbúðafjölda, ekki hlutfall íbúða sem seldust. Fyrir
        póstnúmer og önnur sveitarfélög fannst ekkert gagnasafn með samræmdum
        mörkum, svo slíkar tölur eru ekki birtar.
      </p>

      <h2>Einingar í fjölbýli og staðsetning á korti</h2>
      <p>
        Merking eignar (FEPILOG í kaupskrá) er matshlutanúmer og
        eignarhaldsnúmer aðaleignar, t.d. 01-0302: matshluti 01, hæðarnúmer 03,
        rými 02 samkvæmt skráningarkerfi fasteignaskrár. Aðeins sex stafa
        merkingar eru túlkaðar; aðrar eru sýndar óbreyttar. Ef tvær eignir á
        sama staðfangi bera sömu merkingu er það tekið fram í stað þess að
        giska. Punktar á korti eru hnit staðfangs úr Staðfangaskrá HMS, ekki
        staðsetning einstakrar íbúðar, og allar eignir á staðfanginu deila
        punkti. Þar sem Staðfangaskrá tilgreinir tegund hnits (t.d.
        megininngangur eða áætlaður miðpunktur), yfirferð eða skekkjumörk er það
        sýnt. Sölur án áreiðanlegra hnita eru áfram í öllum tölum og listum.
      </p>

      <h2>Vöktunarkort og eignavakt</h2>
      <p>
        Síðan „Til sölu“ sýnir auglýstar eignir með ásettu verði af
        fasteignir.visir.is, uppfærðar á þriggja klukkustunda fresti og aðeins
        fyrir innskráða notendur. Auglýsingar sem voru þegar á markaði þegar
        söfnun hófst eru ekki merktar nýjar. Ásett verð er aldrei blandað við
        þinglýst kaupverð eða tölur sem af þeim eru reiknaðar. Eign sem hverfur
        úr auglýsingum er merkt „Ekki lengur auglýst“, aldrei „seld“ nema
        auglýsandinn segi það. Vöktun nær aðeins til eigna með nákvæma
        staðsetningu.
      </p>

      <h2>Eignir til sölu (Eignaleit)</h2>
      <p>
        Eignaleit sýnir eignir sem eru auglýstar til sölu á{" "}
        <a href="https://fasteignir.visir.is">fasteignir.visir.is</a>. Listinn
        er uppfærður á þriggja klukkustunda fresti og er aðeins sýndur
        innskráðum notendum, eins og auglýsingasafnið; eignir kunna að hafa
        selst eða verið teknar úr sölu síðan. Eign sem fleiri en ein
        fasteignasala auglýsir birtist einu sinni. Verðin eru ásett verð, ekki
        kaupverð, og eru aldrei notuð í verðtölur, dreifingar eða verðmat
        vefsins. Staðsetning er fundin með nákvæmri samsvörun götu, húsnúmers og
        póstnúmers í Staðfangaskrá HMS, annars úr auglýsingunni sjálfri.
        Samanburður við miðgildi notar þinglýsta kaupsamninga sömu tegundar í
        sama póstnúmeri síðustu 12 mánuði og er aðeins sýndur þegar þeir eru að
        minnsta kosti 5.
      </p>
      <p>
        Innskráðir notendur sjá hverja auglýsingu í heild: myndir, lýsingu og
        upplýsingar auglýsandans (fastanúmer, byggingarár, fasteignamat,
        brunabótamat og eiginleika eins og bílskúr eða lyftu). Auglýsingasíðan
        er lesin þegar auglýsing birtist fyrst og aftur þegar verð breytist.
        Myndirnar eru birtar beint af fasteignir.visir.is og aldrei afritaðar.
        Fastanúmer auglýsingarinnar tengir hana við íbúð í fasteignaskrá, og
        framkvæmdir sem lýsingin nefnir eru lesnar úr henni sem óstaðfestar
        upplýsingar auglýsanda. Svalir, garður, lyfta, bílskúr og eigið
        bílastæði eru líka lesin úr lýsingunni, því auglýsendur merkja þau oft
        ekki sem eiginleika: orð sem eru neituð („engar svalir“) eða aðeins
        möguleiki („möguleiki á svölum“) teljast ekki með. Á auglýsingasíðunni
        eru þau merkt „úr lýsingu“. Lýsing sem segir að bílskúr fylgi sumum
        íbúðum í húsinu getur því ranglega merkt íbúð með bílskúr.
      </p>

      <h2>Persónuvernd og endurnotkun</h2>
      <p>
        Vefurinn birtir upplýsingar um eignir og opinbera kaupsamninga. Við
        reynum ekki að bera kennsl á kaupendur, seljendur eða íbúa. Engin
        innskráning er nauðsynleg. Útlitsval, vistaðar leitir og óvistuð
        vaktarsvæði vistast í vafranum. Kortaflísar eru sóttar til
        kortaþjónustu. Skráir þú eignavakt geymum við netfangið, vaktarsvæðin,
        síurnar og hvaða eignir hafa verið tilkynntar, eingöngu til að senda
        tilkynningarnar. Afskráning eyðir öllu þessu.
      </p>
      <p>
        Endurnotkun HMS-gagna er háð{" "}
        <a href="https://hms.is/gogn-og-maelabord/grunngogntilnidurhals/kaupskra-fasteigna">
          upprunatilvísun og birtum notkunarleiðbeiningum
        </a>
        . Gögnin fela ekki í sér ábyrgð eða opinbera staðfestingu á niðurstöðum
        þessa vefs.
      </p>
    </main>
  );
}
