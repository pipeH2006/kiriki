# 🃏 Kiriki

Juego de cartas multijugador online basado en una baraja de póker. Los amigos se unen
desde el navegador con un código de sala, sin instalar nada.

## Cómo ejecutarlo en local

Necesitas [Node.js](https://nodejs.org) instalado.

```bash
npm install
npm start
```

Abre `http://localhost:3000` en el navegador. Para probar con amigos en local, abre la
misma URL desde varios navegadores (o usa una herramienta como ngrok para compartirlo).

¿Sin amigos a mano? Pulsa **Jugar contra la máquina** en la pantalla de inicio.

### Pruebas

```bash
npm test
```

Comprueba las reglas y la reconexión, y juega una partida completa contra el bot. Levanta su propio
servidor, así que no hace falta tener el juego abierto.

## Cómo desplegarlo gratis (para jugar online con amigos)

La opción más sencilla es **Render** (gratis):

1. Sube este proyecto a un repositorio de **GitHub**.
2. Entra a [render.com](https://render.com) y crea una cuenta gratuita.
3. Clic en **New → Web Service** y conecta tu repositorio.
4. Configura:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
5. Pulsa **Deploy**. Render te dará una URL pública (`https://tusala.onrender.com`)
   que puedes compartir con tus amigos.

> Nota: en el plan gratuito, Render "duerme" el servicio si nadie lo usa durante un rato.
> La primera conexión puede tardar ~30-60 s en despertar. Alternativas gratuitas:
> **Railway**, **Glitch**, o **Fly.io** (con un pequeño crédito).

---

## Reglas

### Objetivo
Que tus cartas sumen **menos puntos** que las de los demás.

| Carta | Puntos |
|-------|--------|
| A | 1 |
| 2 al 10 | Su número |
| J / Q / K negra | 11 / 12 / 13 |
| **K roja** | **0** |

### Reparto
- Baraja de **52 cartas** de póker.
- Cada jugador recibe **4 cartas** en una matriz **2×2**.
- Al inicio solo ves **2 de tus cartas** (boca arriba); las otras 2 están boca abajo
  (ni tú las conoces) y las vas revelando con el tiempo.
- Una carta **central** (numérica) da comienzo al juego.

### Turno — 1 acción por turno
En tu turno puedes:
1. **Revelar** una de tus cartas boca abajo.
2. **Lanzar** al centro una carta numérica (A–10) que tenga el **mismo valor o palo**
   que la carta central.
3. Jugar una **carta especial** (J, Q o K), que pasa a ser la carta central.
4. **Tomar la carta central** y dejar en su lugar una de las tuyas, visible u oculta.
5. Decir **kiriki**.

### Cartas especiales
| Carta | Efecto |
|-------|--------|
| **J** (cualquier color) | **Ver** una carta de un contrincante, **sin cambiarla**. |
| **Q** | **Cambiar sin mirar** una carta tuya por una de un contrincante (a ciegas). |
| **K negra** (♠ picas / ♣ tréboles) | **Cambiar viendo** la carta del contrincante. |
| **K roja** (♥ corazones / ♦ diamantes) | **Vale 0**: la puedes **lanzar en cualquier momento** (incluso fuera de tu turno). |

### Regla de coincidencia / Bloqueo
Si en el centro hay una carta y tú tienes una numérica del **mismo valor o palo**:
- **Fuera de tu turno** → la lanzas de inmediato = **bloqueo**, y **robas el turno**
  al jugador actual.
- **En tu turno** → no pierdes el turno y puedes realizar **otra jugada**.

### Kiriki y final
- Quien dice **kiriki** gasta su turno y cada uno de los demás juega **un turno más**.
- En esa última ronda no se puede bloquear.
- Después se muestran todas las cartas y gana la **suma más baja**. Si hay empate, se comparte
  la victoria.
- Quedarte sin cartas cuenta como 0 puntos y como decir kiriki.

---

## Estructura del proyecto

```
kiriki/
├── server.js          # Servidor Node.js + Socket.IO (lógica, estado del juego y bot)
├── rules.test.js      # Pruebas de las reglas
├── reconnection.test.js  # Pruebas de reconexión
├── test-bot.js        # Prueba de una partida completa contra el bot
├── package.json
├── public/
│   ├── index.html     # Interfaz
│   ├── style.css      # Estilos
│   ├── client.js      # Lógica del cliente
│   ├── cards.js       # Dibujo de las cartas
│   ├── motion.js      # Animaciones de las jugadas
│   ├── felt.png       # Textura del paño
│   └── fonts/         # Tipografía del título y las cartas
└── README.md
```

## Decisiones de diseño (fáciles de ajustar)

Algunos detalles no quedaron 100 % especificados y se resolvieron así; si quieres
cambiar algo, dímelo:

- **Cartas especiales**: al jugar una J, Q o K sale de tu mano, activa su efecto y pasa a ser
  la carta del centro. No necesitan coincidir con la carta anterior.
- **Coincidencia**: solo las cartas numéricas (A–10) se lanzan por coincidencia, de valor o de palo.
- **Revelar**: al repartir ves 2 cartas al azar; puedes revelar el resto con la acción
  "Revelar" (cuesta un turno).
- **Tomar la del centro**: la carta que tomas queda boca arriba para ti y oculta para los
  demás. La que dejas no activa ningún poder, aunque sea una J, Q o K.
- **Mazo**: solo se usa para repartir.
- **Desconexión**: si a un jugador se le cae la conexión, tiene 2 minutos para volver a su
  sitio, con sus mismas cartas; basta con recargar la misma pestaña. Mientras tanto se salta
  su turno o, si queda un solo jugador conectado, la partida se pausa. Si nadie vuelve a
  tiempo, gana quien siga conectado. Con el botón **Salir** se abandona sin poder volver.

El límite actual de jugadores por sala es 6.
