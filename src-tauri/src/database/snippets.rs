//! Command snippets library: searchable, reusable commands with placeholders.

use sqlx::Row;

use super::Db;
use crate::error::{AppError, AppResult};
use crate::models::{new_id, now, Snippet, SnippetInput};

fn row_to_snippet(r: &sqlx::sqlite::SqliteRow) -> Snippet {
    Snippet {
        id: r.get("id"),
        name: r.get("name"),
        command: r.get("command"),
        description: r.get("description"),
        folder: r.get("folder"),
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    }
}

impl Db {
    pub async fn list_snippets(&self) -> AppResult<Vec<Snippet>> {
        let rows = sqlx::query("SELECT * FROM snippets ORDER BY name COLLATE NOCASE").fetch_all(&self.pool).await?;
        Ok(rows.iter().map(row_to_snippet).collect())
    }

    pub async fn get_snippet(&self, id: &str) -> AppResult<Snippet> {
        sqlx::query("SELECT * FROM snippets WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .map(|r| row_to_snippet(&r))
            .ok_or_else(|| AppError::NotFound(format!("snippet {id}")))
    }

    pub async fn create_snippet(&self, mut input: SnippetInput) -> AppResult<Snippet> {
        input.validate()?;
        let id = new_id();
        let ts = now();
        sqlx::query(
            "INSERT INTO snippets (id, name, command, description, folder, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&input.name)
        .bind(&input.command)
        .bind(&input.description)
        .bind(&input.folder)
        .bind(&ts)
        .bind(&ts)
        .execute(&self.pool)
        .await?;
        self.get_snippet(&id).await
    }

    pub async fn update_snippet(&self, id: &str, mut input: SnippetInput) -> AppResult<Snippet> {
        input.validate()?;
        let n = sqlx::query(
            "UPDATE snippets SET name = ?, command = ?, description = ?, folder = ?, updated_at = ? WHERE id = ?",
        )
        .bind(&input.name)
        .bind(&input.command)
        .bind(&input.description)
        .bind(&input.folder)
        .bind(now())
        .bind(id)
        .execute(&self.pool)
        .await?
        .rows_affected();
        if n == 0 {
            return Err(AppError::NotFound(format!("snippet {id}")));
        }
        self.get_snippet(id).await
    }

    pub async fn delete_snippet(&self, id: &str) -> AppResult<()> {
        sqlx::query("DELETE FROM snippets WHERE id = ?").bind(id).execute(&self.pool).await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(name: &str, command: &str) -> SnippetInput {
        SnippetInput { name: name.into(), command: command.into(), description: None, folder: None }
    }

    #[tokio::test]
    async fn crud_roundtrip() {
        let db = Db::open_memory().await.unwrap();
        assert!(db.list_snippets().await.unwrap().is_empty());

        let mut created = input("Tail syslog", "sudo tail -f /var/log/syslog");
        created.folder = Some("  Logs  ".into());
        created.description = Some("  Follow the system log  ".into());
        let s = db.create_snippet(created).await.unwrap();
        assert_eq!(s.name, "Tail syslog");
        assert_eq!(s.folder.as_deref(), Some("Logs"), "folder is trimmed");
        assert_eq!(s.description.as_deref(), Some("Follow the system log"));

        let list = db.list_snippets().await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, s.id);

        let mut edit = input("SSH to host", "ssh {{user}}@{{host}} -p {{port}}");
        edit.folder = Some("".into());
        let updated = db.update_snippet(&s.id, edit).await.unwrap();
        assert_eq!(updated.command, "ssh {{user}}@{{host}} -p {{port}}", "placeholders stored verbatim");
        assert_eq!(updated.folder, None, "blank folder clears to NULL");
        assert_eq!(updated.id, s.id, "id is stable across updates");

        db.delete_snippet(&s.id).await.unwrap();
        assert!(db.list_snippets().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn rejects_invalid_input() {
        let db = Db::open_memory().await.unwrap();
        assert!(db.create_snippet(input("   ", "ls")).await.is_err(), "empty name rejected");
        assert!(db.create_snippet(input("empty", "   ")).await.is_err(), "empty command rejected");
        assert!(db.list_snippets().await.unwrap().is_empty(), "nothing persisted on failure");
    }

    #[tokio::test]
    async fn update_missing_is_not_found() {
        let db = Db::open_memory().await.unwrap();
        assert!(db.update_snippet("does-not-exist", input("x", "ls")).await.is_err());
    }
}
