// La charla vuelve a Lucía si el cliente escribe tras 48 hs callado, pero una sola vez por regreso (5/12, Guillermina).
import { assertEquals } from "jsr:@std/assert@1.0.13";
import { volvioTrasElArchivo } from "../../supabase/functions/worker/atender.ts";

Deno.test("vuelve tras 48 hs sin mensajes: la charla vuelve a Lucía", () => {
  assertEquals(volvioTrasElArchivo({ antes: "2026-10-14T14:13:00Z", respuesta: "2026-10-14T14:13:00Z", ahora: "2026-11-30T11:34:00Z" }), true);
});

Deno.test("Guillermina: un mensaje a los 15 minutos de volver, con respuesta en el medio, no cierra la derivación", () => {
  // 30/11: volvió 08:34, Lucía contestó y derivó 08:35, ella siguió escribiendo 08:36.
  assertEquals(volvioTrasElArchivo({ antes: "2026-10-14T14:13:00Z", respuesta: "2026-11-30T11:35:48Z", ahora: "2026-11-30T11:36:00Z" }), false);
});

Deno.test("dos mensajes seguidos al volver, antes de cualquier respuesta: sigue contando como regreso", () => {
  assertEquals(volvioTrasElArchivo({ antes: "2026-10-14T14:13:00Z", respuesta: "2026-10-14T14:13:00Z", ahora: "2026-11-30T11:34:30Z" }), true);
});

Deno.test("primer mensaje de la charla o charla activa: no", () => {
  assertEquals(volvioTrasElArchivo({ antes: null, respuesta: null, ahora: "2026-11-30T11:34:00Z" }), false);
  assertEquals(volvioTrasElArchivo({ antes: "2026-11-29T11:34:00Z", respuesta: "2026-11-29T11:34:00Z", ahora: "2026-11-30T11:34:00Z" }), false);
});
