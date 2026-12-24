# LoboPlay

Servidor de partidas en directo para mis juegos web: salas privadas con código, estadísticas y compañeros en línea, sin cuentas. El primero es [CatDoku](https://github.com/johnlobo/CatDokuApp).

- **Común** (`src/rooms.ts`, `src/server.ts`): salas, apodos, anfitrión, cuenta atrás, rondas, puntos, revancha, reconexión y límites.
- **Lo que se guarda** (`src/store.ts`): jugadores y resultados, en un fichero SQLite (`node:sqlite`).
- **Quién está** (`src/presence.ts`): compañeros en línea e invitaciones.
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
- **Bots**: quien manda los añade, cambia o quita con `bot` en la espera. Con `bots` en `create` se empieza a jugar sin sala de espera. Dejan su sitio a quien entra, y las partidas con bots no se guardan.
- **Quién es**: la app crea una clave al azar y la manda en `key` al entrar. Sin ella se juega igual, pero no cuenta. Los demás solo ven un `pid`.
- **La otra conexión**: con la app abierta, `hello` por un WebSocket aparte. Por ahí llegan `me` (estadísticas y compañeros, cada vez que cambian) e `invite`. También sirve para quitar a un compañero (`remove`), cambiar de móvil (`link` y `claim`) y borrarlo todo (`wipe`).
- **Tiempos**: con la partida en marcha se guarda el sitio 1 minuto, y en la espera 5. Una sala sin actividad se borra a los 10 minutos.

## Estadísticas

Al terminar una partida, la sala da un `Report` y el servidor lo guarda. Quien se va a medias la pierde; si nadie ha puesto un gato, no se apunta. El marcador entre dos jugadores cuenta quién quedó por delante, también en partidas de más de dos.

Están en `DATA/loboplay.db` (por defecto, `data/`), con una copia diaria en `DATA/copias` (las siete últimas). Para recuperar una: parar el servidor, borrar `loboplay.db-wal` y `loboplay.db-shm`, y poner la copia en el sitio de `loboplay.db`.

## Añadir un juego

1. `src/games/<juego>/protocol.ts`: ajustes (con `wins`, las rondas que hay que ganar), jugada y lo que se ve de la ronda.
2. `src/games/<juego>/game.ts`: un `Game` (ver `src/rooms.ts`). `format()` dice cómo va la partida: cada uno por su cuenta, por equipos, todos juntos o por eliminación. `view()` decide qué ve cada jugador: lo que no deba saber no puede salir de ahí. `kind()` y `detail()` son para las estadísticas. Para que haya bots, `bots()` y, en la ronda, `think()`.
3. Registrarlo en `src/main.ts` y poner `ORIGINS_<JUEGO>` en `compose.yml`.
4. En Caddy, `handle /partidas/*` en la web del juego.

Vale para juegos de turnos o de «quién llega antes». Uno de acción, con muchas actualizaciones por segundo, necesitaría otro diseño.

## CatDoku

- **Carrera** (2 a 8): cada uno su tablero. De los demás se sabe cuántos gatos llevan, no dónde.
- **Conquista** (2 a 4): un tablero para todos; el gato es de quien lo encuentra primero.
- **Equipos** (4): conquista de dos contra dos.
- **Cooperativo** (2 a 4): un tablero de 8×8 a 11×11 entre todos, con X compartidas (`x`) y 3 vidas del grupo. No cambia el marcador entre jugadores.
- **Maratón** (2 a 8): tableros seguidos, los mismos para todos, durante 3 a 6 minutos. Se puede saltar uno (`skip`) a cambio de 5 segundos.
- **Eliminación** (3 a 8): cada ronda cae el último, y se queda mirando a quien va primero.
- Un gato equivocado deja 5 segundos sin poder poner otro (en cooperativo cuesta una vida). En los empates gana quien ha fallado menos y, si no, quien llegó antes a esa cuenta.
- **Bots** (`bot.ts`), menos en Equipos y Cooperativo: razonan con las pistas de la app (`hint.ts`, copia de `src/core/hint.ts` de CatDokuApp) y tardan según lo difícil que sea cada paso. En 7×7 acaban en unos 190, 106, 62 y 35 s, del nivel más fácil al más difícil. Los ritmos están en `LEVELS`.
- `boards.json`: 100 tableros de cada tamaño de 6×6 a 9×9 y 24 de 10×10 y de 11×11 (las regiones y filas, en base 36), generados con `generator/gen_multi.py` de CatDokuApp. No están entre los niveles ni los retos.

## Seguridad

Cualquiera puede conectarse, así que:

- El contenedor está aislado (`compose.yml`): red propia sin salida, a la que solo llega Caddy; sin claves ni permisos. Solo puede escribir en su carpeta de datos.
- Solo entran las webs de cada juego (cabecera `Origin`). Eso frena a otras webs, no a un programa.
- Límites: conexiones por IP y en total, salas, salas creadas por IP, códigos fallados, tamaño y frecuencia de los mensajes.
- Se guardan un apodo y los resultados, ni correos ni contraseñas; de la clave de cada móvil, solo su huella. Cada uno puede borrar lo suyo (en las copias dura hasta 7 días más), y quien no juega en un año se borra solo. Sin chat.
- Solo se ven en línea los que han jugado juntos y no se han quitado, y cada uno puede ocultarse.
- La base de datos tiene tope: jugadores nuevos por IP, partidas por jugador y día, y 100 MB en total.
- La solución del tablero no sale del servidor hasta que acaba la ronda. Aun así, un programa puede resolver el tablero: vale para jugar entre amigos, no para una clasificación.

## Despliegue

Como el resto de apps: al **publicar una Release**, `release.yml` construye `ghcr.io/johnlobo/loboplay` y la despliega en vps1 (`~/bin/deploy-app loboplay`). Al actualizar se pierden las partidas en marcha.
