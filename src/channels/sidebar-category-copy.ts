export const categoryNameLimit = 22;

export const sidebarCategoryCopy = {
  en: {
    collapse: "Collapse category",
    commandFailed: "Could not confirm the change.",
    membershipActive: "You’re currently a member of this channel.",
    expand: "Expand category",
    rename: "Rename",
    readAll: "Mark all as read",
    leave: "Leave channel",
    publicLeave: "You can rejoin this public channel at any time.",
    leaveTitle: "Leave channel?",
    privateLeaveTitle: "Leave private channel?",
    readAllTitle: "Mark this category as read?",
    confirmRead: "Mark read",
    privateLeave:
      "You’ll need another invitation to rejoin this private channel.",
    muteCategory: "Mute category",
    unmuteCategory: "Unmute category",
    read: "Mark as read",
    unread: "Mark as unread",
    mute: "Mute",
    unmute: "Unmute",
    checkMute: "Check mute setting",
    copyLink: "Copy link",
    copied: "Channel link copied.",
    copyFailed: "Could not copy the channel link.",

    sort: "Sort by",
    show: "Show",
    alpha: "Alphabetically",
    recent: "Most recent activity",
    manual: "Manually",
    menu: (name: string) => `Actions for ${name}`,
    create: "New category",
    createButton: "Create",
    remove: "Delete category",
    removeButton: "Delete",
    moveUp: "Move up",
    moveDown: "Move down",
    move: "Move to…",
    moving: "Moving…",
    moveLifted: (name: string, count: number) =>
      count > 1
        ? `Lifted ${count} selected conversations.`
        : `Lifted “${name}”.`,
    movePosition: (name: string, at: number, total: number) =>
      `${name}, ${at} of ${total}.`,
    moveCancelled: "Move cancelled.",
    offlineMove:
      "No connection. Move the channels when the connection returns.",
    moveUnconfirmed: "Could not confirm the move. Check the category list.",
    notMoved: "The move was not confirmed.",
    movePlacementChanged: "The category list changed after the move.",
    partlyMovedTo: (count: number, all: number, name: string) =>
      `“${name}” now contains ${count} of ${all} selected conversations.`,
    movedTo: (count: number, name: string) => `Moved ${count} to “${name}”.`,
    name: "Category name",
    cancel: "Cancel",
    back: "Back",
    close: "Close",
    done: "Done",
    creating: "Creating…",
    removing: "Deleting…",
    checking: "Checking…",
    check: "Check the list",
    createdTitle: (name: string) => `Category “${name}” created`,
    removedTitle: (name: string) => `Category “${name}” deleted`,
    updateFailed: "Could not update the category list.",
    count: (length: number) =>
      `${length} of 22${length > 22 ? ` — ${length - 22} over` : ""}`,
    tooLong: (over: number) =>
      `The name exceeds 22 characters. Remove ${over}.`,
    unique: "Enter a unique name.",
    refusedCreate: "The server declined the request. Try again.",
    refusedDelete:
      "The server declined the request. The category is still there.",
    offlineCreate:
      "No connection. Create the category when the connection returns.",
    offlineDelete:
      "No connection. Delete the category when the connection returns.",
    pendingCreate: (name: string) =>
      `“${name}” is already being created. Wait for the server response.`,
    pendingDelete: (name: string) =>
      `“${name}” is already being deleted. Wait for the server response.`,
    lostCreate: (name: string) =>
      `The connection dropped before the server responded. “${name}” may have been created. Repeating could create a duplicate. We’ll check the list when the connection returns.`,
    lostDelete:
      "The connection dropped before the server responded. The category may have been deleted. Try again when the connection returns.",
    checkingOffline: "No connection. We’ll check when it returns.",
    checkFailed: "Could not read the list. Try checking again.",
    listFound: (name: string) =>
      `The server’s category list includes “${name}”.`,
    listMissing: (name: string) =>
      `The updated category list does not include “${name}”. You can create it again.`,
    listStill: (name: string) =>
      `“${name}” is still in the server’s list. Delete it again if needed.`,
    listRemoved: (name: string) =>
      `The updated category list does not include “${name}”.`,
    created: (name: string) => `Category “${name}” created.`,
    left: (names: string[]) =>
      ` The server left ${names.map((name) => `“${name}”`).join(", ")} in place.`,
    removed: (name: string) =>
      `Category “${name}” deleted. Channels moved to Channels and conversations to Direct messages.`,
    deleteTitle: (name: string) => `Delete category “${name}”?`,
    deleteNote:
      "Channels will move to Channels and conversations to Direct messages. You will stay in the channels and keep your messages.",
    keepDraft: (name: string) => ` “${name}” will stay open with its draft.`,
    createFailed: (name: string) =>
      `Could not create “${name}”. The server declined the request.`,
    deleteFailed: (name: string) => `Could not delete “${name}”.`,
    managed: "Channels in managed categories cannot be moved.",
    readRights: "Checking where channels can be moved…",
    noRights: "Could not check where channels can be moved.",
    unavailable: "The category or channels are no longer available.",
    selected: (count: number) => `Selected: ${count}`,
    selectionCleared: "Selection cleared.",
  },
  ru: {
    collapse: "Свернуть категорию",
    commandFailed: "Не удалось подтвердить изменение.",
    membershipActive: "Вы состоите в этом канале.",
    expand: "Развернуть категорию",
    rename: "Переименовать",
    readAll: "Отметить все прочитанными",
    leave: "Покинуть канал",
    publicLeave: "Вернуться в канал можно в любой момент.",
    leaveTitle: "Покинуть канал?",
    privateLeaveTitle: "Покинуть закрытый канал?",
    readAllTitle: "Отметить категорию прочитанной?",
    confirmRead: "Отметить",
    privateLeave:
      "Чтобы вернуться в закрытый канал, понадобится новое приглашение.",
    muteCategory: "Приглушить категорию",
    unmuteCategory: "Включить звук категории",
    read: "Отметить прочитанным",
    unread: "Отметить непрочитанным",
    mute: "Приглушить",
    unmute: "Включить звук",
    checkMute: "Проверить настройку звука",
    copyLink: "Скопировать ссылку",
    copied: "Ссылка на канал скопирована.",
    copyFailed: "Не удалось скопировать ссылку на канал.",

    sort: "Сортировка",
    show: "Показывать",
    alpha: "По алфавиту",
    recent: "По последней активности",
    manual: "Вручную",
    menu: (name: string) => `Действия категории «${name}»`,
    create: "Новая категория",
    createButton: "Создать",
    remove: "Удалить категорию",
    removeButton: "Удалить",
    moveUp: "Переместить выше",
    moveDown: "Переместить ниже",
    move: "Переместить в…",
    moving: "Перемещаем…",
    moveLifted: (name: string, count: number) =>
      count > 1 ? `Подняты выбранные: ${count}.` : `«${name}» поднят.`,
    movePosition: (name: string, at: number, total: number) =>
      `${name}, ${at} из ${total}.`,
    moveCancelled: "Перемещение отменено.",
    offlineMove: "Нет подключения. Переместите каналы, когда связь вернётся.",
    moveUnconfirmed:
      "Не удалось подтвердить перенос. Проверьте список категорий.",
    notMoved: "Перенос не подтверждён.",
    movePlacementChanged: "Список категорий изменился после переноса.",
    partlyMovedTo: (count: number, all: number, name: string) =>
      `В категории «${name}» теперь ${count} из ${all} выбранных бесед.`,
    movedTo: (count: number, name: string) =>
      `Перенесено: ${count}, «${name}».`,
    name: "Название категории",
    cancel: "Отмена",
    back: "Назад",
    close: "Закрыть",
    done: "Готово",
    creating: "Создаём…",
    removing: "Удаляем…",
    checking: "Проверяем…",
    check: "Проверить список",
    createdTitle: (name: string) => `Категория «${name}» создана`,
    removedTitle: (name: string) => `Категория «${name}» удалена`,
    updateFailed: "Не удалось обновить список категорий.",
    count: (length: number) =>
      `${length} из 22${length > 22 ? ` — на ${length - 22} больше` : ""}`,
    tooLong: (over: number) =>
      `Название длиннее 22 знаков: сократите на ${over}.`,
    unique: "Введите уникальное название.",
    refusedCreate: "Не создали: сервер отказал. Попробуйте ещё раз.",
    refusedDelete: "Не удалили: сервер отказал. Категория на месте.",
    offlineCreate:
      "Нет связи: категорию не создали. Создайте её, когда связь вернётся.",
    offlineDelete:
      "Нет связи: категорию не удалили. Удалите её, когда связь вернётся.",
    pendingCreate: (name: string) =>
      `Категорию «${name}» уже создаём: дождитесь ответа сервера.`,
    pendingDelete: (name: string) =>
      `Категорию «${name}» уже удаляем: дождитесь ответа сервера.`,
    lostCreate: (name: string) =>
      `Связь пропала до ответа сервера: категория «${name}» могла создаться. Повторять не будем, иначе появится вторая. Список категорий проверим, когда связь вернётся.`,
    lostDelete:
      "Связь пропала до ответа сервера: удалена ли категория, неизвестно. Повторите удаление, когда связь вернётся.",
    checkingOffline: "Нет связи: проверим, когда она вернётся.",
    checkFailed: "Список не прочитали. Попробуйте проверить ещё раз.",
    listFound: (name: string) =>
      `Список категорий обновлён с сервера: «${name}» в нём есть.`,
    listMissing: (name: string) =>
      `Список категорий обновлён с сервера: «${name}» в нём нет. Можно создать её снова.`,
    listStill: (name: string) =>
      `Список категорий обновлён с сервера: «${name}» на месте. Удалите её ещё раз, если нужно.`,
    listRemoved: (name: string) =>
      `Список категорий обновлён с сервера: «${name}» в нём нет.`,
    created: (name: string) => `Категория «${name}» создана.`,
    left: (names: string[]) =>
      ` Сервер не перенёс ${names.map((name) => `«${name}»`).join(", ")}: ${names.length > 1 ? "они остались" : "остался"} на прежнем месте.`,
    removed: (name: string) =>
      `Категория «${name}» удалена. Каналы — в «Каналах», беседы — в «Личных сообщениях».`,
    deleteTitle: (name: string) => `Удалить категорию «${name}»?`,
    deleteNote:
      "Каналы вернутся в «Каналы», беседы — в «Личные сообщения». Из каналов вы не выйдете, переписка сохранится.",
    keepDraft: (name: string) =>
      ` «${name}» останется открытым, черновик — в поле.`,
    createFailed: (name: string) =>
      `Категорию «${name}» не создали: сервер отказал.`,
    deleteFailed: (name: string) => `Категорию «${name}» не удалили.`,
    managed: "Каналы управляемых категорий нельзя перемещать.",
    readRights: "Проверяем, куда можно переместить каналы…",
    noRights: "Не удалось проверить, куда можно переместить каналы.",
    unavailable: "Категория или каналы больше недоступны.",
    selected: (count: number) => `Выбрано: ${count}`,
    selectionCleared: "Выбор снят.",
  },
};
