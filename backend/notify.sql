SELECT m.id, m.details, m.version, m.assignee AS recipient, m.reminder, u.telegram, a.name, 0 AS own
    FROM missions m JOIN users u ON m.assignee=u.id JOIN users a ON m.author=a.id
    WHERE u.telegram IS NOT NULL AND m.finished IS NULL AND
    (m.announced IS NULL OR m.reminder<=?)
    UNION ALL
    SELECT m.id, m.details, m.version, m.author, json_extract(m.details,'$.authorReminder'), a.telegram, a.name, 1
    FROM missions m JOIN users a ON m.author=a.id
    WHERE a.telegram IS NOT NULL AND m.finished IS NULL AND json_extract(m.details,'$.authorReminder')<=?
    ORDER BY 1 DESC
