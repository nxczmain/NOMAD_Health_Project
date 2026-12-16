# Cómo busca documentos Ham

En **Chat with Ham** y **Health → Physical**, NOMAD conserva el mensaje original del astronauta y usa una copia para corregir errores claros, como `diharrea` → `diarrhea`. Si hay dos interpretaciones plausibles, como `hip` o `lip`, Ham pide una aclaración en inglés y retoma la búsqueda con la respuesta. Las alertas conservan la prioridad.

```mermaid
flowchart TD
    A[Mensaje del astronauta] --> B[Preparar una copia y revisar si hay una alerta]
    B -->|Alerta| C[Mostrar alerta]
    B -->|Consulta| D[Interpretar intención, término y contexto]
    D -->|Duda que cambia la búsqueda| E[Pedir aclaración en inglés]
    E --> D
    D -->|Catálogo, Body map o navegación| F[Consultar la ruta directa]
    D -->|Pregunta sobre documentos| G[Validar los términos contra el mensaje y el contexto pertinente]
    G --> H[Recuperar pasajes]
    H --> I[Revisar la evidencia y citar el pasaje que respalda la respuesta]
```

MedGemma ayuda a interpretar qué pide el astronauta y revisar los pasajes. Qwen redacta las respuestas en párrafos. El **Response inspector** permite ver el mensaje preparado y los términos que usó la búsqueda. Por ejemplo, después de una consulta sobre Voltaren, `I also seem to be having diharrea` busca `diarrhea`. Si el astronauta pregunta `What do you mean by heavy bleeding?`, Ham busca una definición y puede reformular la pregunta anterior.

## Propuesta de organización por pasaje

La propuesta conserva las carpetas de la biblioteca y añade al índice etiquetas por pasaje. Cada ficha indica el tema, el tipo de información, la etapa o situación de misión y su procedencia. La búsqueda podría ordenar pasajes de un mismo tema de manera distinta según la intención. Esta propuesta queda como documentación de diseño para una actualización futura.

| Pregunta de ejemplo | Intención y contexto | Referencia que tendría prioridad |
| --- | --- | --- |
| `What do you mean by heavy bleeding?` | Explicación de una señal | Ficha de reconocimiento de sangrado externo |
| `What does the onboard guide say about severe external bleeding?` | Procedimiento a bordo | Guía de entrenamiento para emergencias por sangrado, traumatismo y quemaduras |
| `What gauze is listed in the 2015 ISS medical kit?` | Inventario histórico de la ISS | Catálogo del kit médico de 2015, página 7 |
| `What does circadian desynchrony mean?` | Definición en el contexto de vuelo espacial | Boletín médico de la NASA sobre desincronización circadiana |
| `What should I mention about my sleep in my ISS medical check-in?` | Preparar una consulta de la ISS | Ficha de NASA Crew Health Consoles sobre los chequeos médicos |
| `What does NASA require for spacecraft sleeping quarters?` | Verificar un requisito de diseño | Estándar de la NASA aplicable al alojamiento para dormir |
