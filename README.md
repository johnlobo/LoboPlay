# LoboPlay

Servidor de partidas en directo para mis juegos web: salas privadas con código, sin cuentas ni base de datos. El primero es [CatDoku](https://github.com/johnlobo/CatDokuApp).

- **Común** (`src/rooms.ts`, `src/server.ts`): salas, apodos, anfitrión, cuenta atrás, rondas, puntos, revancha, reconexión y límites.
- **De cada juego** (`src/games/<juego>/`): ajustes, reglas y qué ve cada jugador.

Node ejecuta el TypeScript directamente; la única dependencia es `ws`.

## Desarrollo

```sh
npm install
npm run dev      # ws://localhost:8787/partidas/<juego>
npm test
npm run check    # tipos
npm run lint
```

Con `npm run dev` también en CatDokuApp, Vite pasa `/partidas` a este servidor. Se juega en dos ventanas, una de ellas de incógnito.

## Protocolo

Un mensaje JSON por trama (`src/protocol.ts`). El servidor manda la sala entera en cada cambio, así que reconectar es recibirla otra vez.

La app lleva una copia de `src/protocol.ts` y de `src/games/<juego>/protocol.ts`; si cambian aquí, hay que copiarlos allí. Si el cambio rompe las apps ya instaladas, sube `PROTOCOL`: las antiguas avisan de que hay una versión nueva.

- **Entrar**: `create` o `join` con el código. El servidor responde con un secreto (`token`) que solo sirve para volver a ese sitio con `resume`.
- **Jugar**: `move`, con el número de ronda. El servidor comprueba cada jugada, y quién fue antes es el orden de llegada.
- **Tiempos**: con la partida en marcha se guarda el sitio 1 minuto, y en la espera 5. Una sala sin actividad se borra a los 10 minutos.

## Añadir un juego

1. `src/games/<juego>/protocol.ts`: ajustes (con `wins`, las rondas que hay que ganar), jugada y lo que se ve de la ronda.
2. `src/games/<juego>/game.ts`: un `Game` (ver `src/rooms.ts`). `view()` decide qué ve cada jugador: lo que no deba saber no puede salir de ahí.
3. Registrarlo en `src/main.ts` y poner `ORIGINS_<JUEGO>` en `compose.yml`.
4. En Caddy, `handle /partidas/*` en la web del juego.

Vale para juegos de turnos o de «quién llega antes». Uno de acción, con muchas actualizaciones por segundo, necesitaría otro diseño.

## CatDoku

- **Carrera** (2 a 8): cada uno su tablero. De los demás se sabe cuántos gatos llevan, no dónde.
- **Conquista** (2 a 4): un tablero para todos; el gato es de quien lo encuentra primero.
- Un gato equivocado deja 5 segundos sin poder poner otro. En los empates gana quien ha fallado menos y, si no, quien llegó antes a esa cuenta.
- `boards.json`: 100 tableros de cada tamaño (6×6 a 9×9), generados con `generator/gen_multi.py` de CatDokuApp. No están entre los niveles ni los retos.

## Seguridad

Cualquiera puede conectarse, así que:

- El contenedor está aislado (`compose.yml`): red propia sin salida, a la que solo llega Caddy; sin volúmenes, claves ni permisos.
- Solo entran las webs de cada juego (cabecera `Origin`). Eso frena a otras webs, no a un programa.
- Límites: conexiones por IP y en total, salas, salas creadas por IP, códigos fallados, tamaño y frecuencia de los mensajes.
- No se guarda nada: un apodo y un código, en memoria, hasta que se borra la sala. Sin chat.
- La solución del tablero no sale del servidor hasta que acaba la ronda. Aun así, un programa puede resolver el tablero: vale para jugar entre amigos, no para una clasificación.

## Despliegue

Como el resto de apps: al **publicar una Release**, `release.yml` construye `ghcr.io/johnlobo/loboplay` y la despliega en vps1 (`~/bin/deploy-app loboplay`). Al actualizar se pierden las partidas en marcha.
