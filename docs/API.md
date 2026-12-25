# API Sidequest

[Контракт продукта](CONTRACT.md) · [Реализация и хранение данных](ARCHITECTURE.md) · [Установка](../README.md)

## Подключение агента

В настройках удалённого MCP-сервера укажите `https://<ваш-домен>/mcp`, транспорт [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http), авторизацию [OAuth](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization). Порт должен совпадать с `PUBLIC_URL`. Лучше начать с автоматического обнаружения и регистрации. В браузере проверьте домен Sidequest и адрес возврата, затем войдите и подтвердите доступ. Пароль Sidequest в настройки агента не вводится.

Укажите resource с полным URL сервера и путём `/mcp`. Для всех операций запросите `missions:create missions:read missions:edit missions:finish`. Если scope пропущен, форма предложит подтвердить все четыре права. У действующих разрешений сохраняются выданные права. Для расширения доступа повторите авторизацию и обновите список инструментов. Для отключения всех агентов своего аккаунта откройте `/oauth/access` в браузере. Созданные миссии сохранятся.

### Инструменты

| Инструмент | Scope | Входные данные |
|---|---|---|
| `create_mission` | `missions:create` | Название, исполнитель и дополнительные поля ниже |
| `search_missions` | `missions:read` | `query` от 1 до 180 символов. До 10 активных миссий в `structuredContent.missions`, включая `id`, `version`, заметки, пункты и место |
| `edit_mission` | `missions:edit` | `id`, `version` и изменяемые поля. Для очистки перечислите `due`, `lead` или `place` в массиве `clear`. Для правки списка используйте `addItems` и `removeItems` с номерами от единицы либо замените список через `items` |
| `finish_mission` | `missions:finish` | `id` и `version` активной миссии |

Например, для переноса вызовите `search_missions` с `{"query":"заказ 123"}`. Если совпадений несколько, уточните выбор. Передайте найденные номер и версию в `edit_mission`, например `{"id":7,"version":2,"due":"2030-07-10T19:00:00+03:00"}`. При конфликте версии запросите актуальную миссию. Для закрытия действуют права исполнителя и проверка обязательных пунктов.

### Создание миссии

`tools/list` возвращает актуальную JSON Schema. Пример поля `params` для `tools/call`:

```json
{
  "name": "create_mission",
  "arguments": {
    "title": "Купить продукты",
    "who": "partner",
    "type": "shopping",
    "items": [{"name": "Молоко"}, {"name": "Хлеб", "optional": true}],
    "requestId": "shopping-42"
  }
}
```

| Аргумент | Значение |
|---|---|
| `title`, обязательно | Непустое название до 90 символов |
| `who`, обязательно | `self` для владельца разрешения, `partner` для второго участника, `together` для обоих |
| `type` | `coffee`, `shopping`, `parcel`, `date`, `walk`, `food`, `pharmacy`, `workout`, `gift` или `other` по умолчанию |
| `note`, `warmth` | Заметка до 800 символов и целое число от 1 до 3, по умолчанию 2 |
| `due`, `lead` | Будущая дата со временем и зоной, например `2030-07-10T18:00:00+03:00`. Для напоминания нужны срок, подключённый бот и интервал в минутах из 5, 10, 15, 30, 60, 120, 1440 |
| `items` | До 60 объектов с `name` до 120 символов и необязательным флагом `optional` |
| `location` | Одно сохранённое место из `home`, `my_work`, `partner_work` |
| `place` | Вместо `location` можно задать `name` до 180 символов, числовые `lat`, `lng` и необязательный `address` до 300 символов |
| `requestId` | Уникальная строка до 120 символов для одного создания в рамках клиента и аккаунта |

При успешном вызове `create_mission` возвращает `structuredContent` с `id` и `url`. В `content` сначала идёт текстовая ссылка, затем [блок изображения MCP](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#image-content) с `type: "image"`, `mimeType: "image/jpeg"` и JPEG в поле `data` (base64). Telegram для этого не нужен. Если картинка недоступна или после создания версия миссии изменилась, ответ содержит только ссылку и структурированные данные.

Для повтора после сетевой ошибки сохраните те же аргументы и `requestId`. При изменённых аргументах с тем же ключом сервер вернёт ошибку. Без ключа каждый вызов создаёт отдельную миссию. Ошибка полей возвращается с `isError: true`. Автор определяется по разрешению. Поля автора и файлы инструмент не принимает.

### Регистрация и обмен токена

Поддерживаются [три варианта регистрации](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration).

- При [DCR](https://www.rfc-editor.org/rfc/rfc7591) клиент отправляет JSON на `POST /oauth/register` и получает HTTP 201 с `client_id`. Для конфиденциального клиента ответ также содержит `client_secret`. Сохраните его при регистрации.
- Для ручной настройки один раз зарегистрируйте клиент с точным callback из настроек агента и внесите полученные реквизиты в агент. Используйте тот же метод аутентификации. Регистрации без действующих разрешений могут быть удалены через 90 дней.
- Для CIMD передайте URL документа как `client_id`. Сервер читает JSON по HTTPS со стандартного порта публичного IPv4-хоста без перенаправлений. Обязательны совпадающий `client_id`, `client_name` и `redirect_uris`. Поддерживаются публичные клиенты с методом `none`.

Пример DCR для локального приложения. Замените адрес возврата своим. Для серверного клиента можно заменить `none` на `client_secret_basic` или `client_secret_post`.

```sh
curl -fsS "$PUBLIC_URL/oauth/register" -H 'Content-Type: application/json' -d '{
  "client_name": "Personal agent",
  "redirect_uris": ["http://127.0.0.1:4141/callback"],
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"],
  "token_endpoint_auth_method": "none"
}'
```

1. Запрос без токена к `/mcp` получает HTTP 401 с `WWW-Authenticate`. Метаданные опубликованы на `/.well-known/oauth-protected-resource/mcp` и `/.well-known/oauth-authorization-server`.
2. Откройте `GET /oauth/authorize` в браузере с `response_type=code`, `client_id`, `redirect_uri`, `state`, `scope`, `resource`, `code_challenge` и `code_challenge_method=S256`. PKCE обязателен для всех клиентов. URI должен совпадать с зарегистрированным. HTTP допустим только для локального возврата. У 127.0.0.1, [::1] и localhost при авторизации может меняться порт. При обмене кода укажите ровно тот же URI с портом, что и при авторизации. Проверьте `state` и `iss` в ответе. Отказ возвращает `error=access_denied`.
3. Отправьте форму `application/x-www-form-urlencoded` на `POST /oauth/token` с `grant_type=authorization_code`, `code`, `redirect_uri`, `code_verifier` и `resource`. Код одноразовый, действует 60 секунд. Метод `none` передаёт `client_id` в форме, `client_secret_basic` передаёт пару через HTTP Basic, `client_secret_post` передаёт оба поля в форме. При DCR без указанного метода выбран Basic.
4. Для `POST /mcp` используйте `Authorization: Bearer <access_token>` и JSON-RPC 2.0. Сервер возвращает JSON, отдельного потока SSE нет. Поддерживаются `server/discover` версии 2026-07-28 и `initialize` версий 2025-11-25, 2025-06-18, 2025-03-26. При наличии `Origin` он должен совпадать с origin Sidequest.
5. Токен действует до 15 минут. Для продления укажите `refresh_token` в `grant_types` регистрации. Scope `offline_access` допустим вместе с любым разрешением на миссии. На том же endpoint обменяйте `grant_type=refresh_token`, `refresh_token` и `resource` с тем же методом клиента. Сохраните новую пару вместо предыдущей. Повтор использованного refresh-токена отзывает разрешение. Через 30 дней нужен новый вход. Для отзыва одной связи отправьте форму с `token` и реквизитами клиента на `POST /oauth/revoke`.

## Внутренний HTTP API приложения

Браузер передаёт cookie сессии, заголовок `X-Sidequest: 1` и JSON для POST. Изменения обычно возвращают обновлённое состояние. Ошибки содержат `error`. При HTTP 409 загрузите свежую версию перед правкой. MCP-токен не заменяет сессию.

| Метод и путь | Данные |
|---|---|
| `POST /api/login`, `POST /api/logout` | Для входа передайте `login` и `password` или подписанные данные `telegram` после привязки |
| `GET /api/state` | Текущий участник, пользователи, настройки, места, план, миссии или `null` без сессии |
| `POST /api/preview` | По `id` и `version` миссии возвращает JSON-строку с JPEG 720 × 720 в base64. Нужна сессия. При устаревшей версии возвращает HTTP 409 |
| `POST /api/missions` | `title`, `type`, числовой `assignee`, необязательные `together`, `note`, `warmth`, `items`, `due` в миллисекундах Unix, `lead`, `place` либо `inside`, вложения. Сервер генерирует снимок автоматически |
| `POST /api/edit` | `id`, `version` и полная новая форма миссии. Поле `original` в пункте списка ссылается на прежний индекс |
| `POST /api/change` | `id`, `version`, `action` из `toggle`, `finish`, `cancel`. Для `toggle` нужен `index` |
| `POST /api/photo`, `POST /api/document` | `id`, `version` и `photo` для снимка либо `add` или `remove` для документа |
| `GET /api/photos/:mission`, `GET /api/documents/:id` | Содержимое доступного вложения |
| `POST /api/places`, `POST /api/favorites` | `slot` и `place` для дома или работы. У избранного свои `scope`, `version`, `names`, `points`, `greenSpaces` |
| `POST /api/layout`, `GET /api/layouts/:version` | Сохранение `version`, `plan`, `previousHome` и чтение конкретной версии |
| `POST /api/telegram`, `POST /api/notifications` | Привязка через `data` или отвязка через `unlink`. Настройки `missions` и `reminders` |

Входящий `POST /api/telegram/webhook` проверяет секрет вебхука Telegram. Подробности форматов приложения в [маршрутах](../backend/src/http.rs), [миссиях](../backend/src/missions.rs) и [настройках](../backend/src/settings.rs).

## JSON планировки

- Базовые поля `schema: 1`, `floorHeight`, `east`, `north`, `angle`, `floors`. Все расстояния в метрах. Поле `home` содержит `name`, `lat`, `lng` и необязательный `address`. Если `home` отсутствует, используется текущая отметка дома.
- Центр общих габаритов этажей сдвигается от отметки на `east` к востоку и `north` к северу. При `angle: 0` верх плана смотрит на север. Поворот `angle` в градусах по часовой стрелке. Высота основания этажа равна `(level - 1) × floorHeight`.
- У каждого этажа есть целый номер `level` и массив `rooms`. У комнаты есть `id`, `name`, `x` вправо и `y` вниз от верхнего левого угла плана, ширина `w`, глубина `h`, индекс цвета `color` от 0 до 8 и массив `objects`.
- По умолчанию комната прямоугольная. Опциональный `outline` задаёт от 3 до 48 вершин `[x,y]` в порядке обхода относительно левого верхнего угла комнаты. Последняя точка соединяется с первой автоматически. Контур должен совпадать с габаритами, без самопересечений.
- Массив `openings` содержит до 32 проёмов. Поле `edge` задаёт номер начальной вершины стены от нуля. Для прямоугольника обход по часовой стрелке от верхнего левого угла. Поле `offset` задаёт отступ вдоль стены, `width` задаёт ширину. В поле `type` укажите `passage` для прохода, `window` для окна или `railing` для перил. При импорте старого плана `door` преобразуется в `passage` с тем же отступом и шириной.
- Для предмета задайте `id`, `name`, [тип модели](../server/plan.ts) в `type`, координаты `x` и `y` относительно комнаты и итоговые размеры `w` и `h`. Необязательные поля `z` для высоты основания над полом, `rotation` для поворота модели на 0, 90, 180 или 270 градусов и `finish` для цвета в формате `#RRGGBB`. При обмене файлами сохраняются прежние `color` и `finish`. На схеме все модели и комнаты показаны в оттенках серого.
- Идентификаторы уникальны в пределах одного этажа. Комнаты не должны пересекаться. Каждый предмет должен помещаться в своей комнате. Можно задать до 10 этажей, 32 комнат на этаже и 48 предметов в комнате.
