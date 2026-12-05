<p align="center">
  <img src="./docs/assets/osa-neon-city.svg" alt="OSA: graffiti i opancerzona osa nad neonowym miastem" width="1200" />
</p>

# OSA JEV — Agent Console

**Prototyp konsoli do obserwowania czatu i cyklu życia zadań workerów.**

Pokazuje, jak uporządkować komunikację z workerem: kolejka, start, wynik albo błąd, zamiast jednego nieczytelnego strumienia logów.

## Co znajdziesz w tej wersji

- Next.js z panelem czatu, polem poleceń i panelem workerów.
- Magistrala zdarzeń definiuje stany pracy dla Hermes, JEV i Cline.
- Implementacje workerów symulują przebieg; ich wyniki nie są wykonaniem zadań przez zewnętrzne runtime’y.

## Pierwszy krok

`npm ci`, następnie `npm run dev`. Zacznij od konsoli, a kontrakt stanów sprawdź w `eventBus.ts`. Build: `npm run build`.

## Granice tego wydania

Ten checkout nie potwierdza połączeń z rzeczywistymi workerami ani stanów usługi o podobnej nazwie.

## Zajrzyj do kodu

- [`components/console/WorkerPanel.tsx`](./components/console/WorkerPanel.tsx)
- [`lib/workers/eventBus.ts`](./lib/workers/eventBus.ts)
- [`lib/workers/jev.ts`](./lib/workers/jev.ts)
- [`lib/workers/hermes.ts`](./lib/workers/hermes.ts)

---

**OsaTechGPT · Neon City** | [Portfolio](https://osatechgpt.dev)
