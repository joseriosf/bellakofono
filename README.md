# Bellakófono

Mando a distancia web para Spotify, de uso personal, con aire de principios de los 2000.
HTML, CSS y JavaScript sin servidor. Usa OAuth con PKCE: no hay Client Secret.

- Necesita Spotify Premium.
- El Client ID va en `config.js` (es público).
- Redirect URI: la URL exacta de la página, con la barra final.
- La app de Spotify está en modo personal: solo entran su dueño y los usuarios que añada.
- Spotify caduca la sesión a los 6 meses; basta con volver a conectar.

Pruebas: `node --test`
