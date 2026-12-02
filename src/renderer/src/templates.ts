import { q } from '../../shared/ddl'

export type RoutineKind = 'view' | 'procedure' | 'function' | 'trigger' | 'event'
export const LABEL: Record<RoutineKind, string> = {
  view: 'View',
  procedure: 'Stored Procedure',
  function: 'Function',
  trigger: 'Trigger',
  event: 'Event'
}

/** SQLyog's editor templates for Create View / Procedure / Function / Trigger / Event. */
export function createTemplate(kind: RoutineKind, db: string, name: string, table: string): string {
  const n = `${q(db)}.${q(name)}`
  switch (kind) {
    case 'view':
      return `CREATE\n    /*[ALGORITHM = {UNDEFINED | MERGE | TEMPTABLE}]\n    [DEFINER = { user | CURRENT_USER }]\n    [SQL SECURITY { DEFINER | INVOKER }]*/\n    VIEW ${n}\n    AS\n(SELECT * FROM ${table ? `${q(db)}.${q(table)}` : '...'});\n`
    case 'procedure':
      return `DELIMITER $$\n\nCREATE\n    /*[DEFINER = { user | CURRENT_USER }]*/\n    PROCEDURE ${n}()\n    /*LANGUAGE SQL\n    | [NOT] DETERMINISTIC\n    | { CONTAINS SQL | NO SQL | READS SQL DATA | MODIFIES SQL DATA }\n    | SQL SECURITY { DEFINER | INVOKER }\n    | COMMENT 'string'*/\n    BEGIN\n\n    END$$\n\nDELIMITER ;\n`
    case 'function':
      return `DELIMITER $$\n\nCREATE\n    /*[DEFINER = { user | CURRENT_USER }]*/\n    FUNCTION ${n}()\n    RETURNS INT\n    DETERMINISTIC\n    /*LANGUAGE SQL\n    | { CONTAINS SQL | NO SQL | READS SQL DATA | MODIFIES SQL DATA }\n    | SQL SECURITY { DEFINER | INVOKER }\n    | COMMENT 'string'*/\n    BEGIN\n        RETURN 1;\n    END$$\n\nDELIMITER ;\n`
    case 'trigger':
      return `DELIMITER $$\n\nCREATE\n    /*[DEFINER = { user | CURRENT_USER }]*/\n    TRIGGER ${n} BEFORE INSERT\n    ON ${q(db)}.${q(table || 'table_name')}\n    FOR EACH ROW BEGIN\n\n    END$$\n\nDELIMITER ;\n`
    case 'event':
      return `DELIMITER $$\n\nCREATE EVENT ${n}\n    ON SCHEDULE EVERY 1 DAY\n    /*[ON COMPLETION [NOT] PRESERVE]\n    [ENABLE | DISABLE]\n    [COMMENT 'comment']*/\n    DO BEGIN\n\n    END$$\n\nDELIMITER ;\n`
  }
}
