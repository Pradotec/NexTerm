use sqlx::Row;

use super::Db;
use crate::error::{AppError, AppResult};
use crate::models::{new_id, now, Folder, FolderInput};

fn row_to_folder(r: &sqlx::sqlite::SqliteRow) -> Folder {
    Folder {
        id: r.get("id"),
        parent_id: r.get("parent_id"),
        name: r.get("name"),
        color: r.get("color"),
        sort_order: r.get("sort_order"),
        expanded: r.get::<i64, _>("expanded") != 0,
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    }
}

fn clean_name(name: &str) -> AppResult<String> {
    let n = name.trim();
    if n.is_empty() {
        return Err(AppError::Validation("folder name is required".into()));
    }
    if n.chars().count() > 128 {
        return Err(AppError::Validation("folder name is too long".into()));
    }
    Ok(n.to_string())
}

impl Db {
    pub async fn list_folders(&self) -> AppResult<Vec<Folder>> {
        let rows =
            sqlx::query("SELECT * FROM folders ORDER BY sort_order, name COLLATE NOCASE").fetch_all(&self.pool).await?;
        Ok(rows.iter().map(row_to_folder).collect())
    }

    pub async fn get_folder(&self, id: &str) -> AppResult<Folder> {
        sqlx::query("SELECT * FROM folders WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .map(|r| row_to_folder(&r))
            .ok_or_else(|| AppError::NotFound(format!("folder {id}")))
    }

    pub async fn create_folder(&self, input: FolderInput) -> AppResult<Folder> {
        let name = clean_name(&input.name)?;
        if let Some(c) = &input.color {
            crate::security::validation::validate_color(c)?;
        }
        if let Some(p) = &input.parent_id {
            self.get_folder(p).await?;
        }
        let id = new_id();
        let ts = now();
        sqlx::query(
            "INSERT INTO folders (id, parent_id, name, color, sort_order, expanded, created_at, updated_at)
             VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM folders), 1, ?, ?)",
        )
        .bind(&id)
        .bind(&input.parent_id)
        .bind(&name)
        .bind(&input.color)
        .bind(&ts)
        .bind(&ts)
        .execute(&self.pool)
        .await?;
        self.get_folder(&id).await
    }

    pub async fn rename_folder(&self, id: &str, name: &str) -> AppResult<Folder> {
        let name = clean_name(name)?;
        let res = sqlx::query("UPDATE folders SET name = ?, updated_at = ? WHERE id = ?")
            .bind(&name)
            .bind(now())
            .bind(id)
            .execute(&self.pool)
            .await?;
        if res.rows_affected() == 0 {
            return Err(AppError::NotFound(format!("folder {id}")));
        }
        self.get_folder(id).await
    }

    pub async fn set_folder_expanded(&self, id: &str, expanded: bool) -> AppResult<()> {
        sqlx::query("UPDATE folders SET expanded = ? WHERE id = ?")
            .bind(expanded as i64)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Moves a folder under a new parent, refusing cycles.
    pub async fn move_folder(&self, id: &str, parent_id: Option<&str>) -> AppResult<Folder> {
        if let Some(p) = parent_id {
            // Walk up from the new parent; if we meet `id`, it would create a cycle.
            let mut cur = Some(p.to_string());
            while let Some(c) = cur {
                if c == id {
                    return Err(AppError::Validation("cannot move a folder into itself".into()));
                }
                cur = self.get_folder(&c).await?.parent_id;
            }
        }
        sqlx::query("UPDATE folders SET parent_id = ?, updated_at = ? WHERE id = ?")
            .bind(parent_id)
            .bind(now())
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.get_folder(id).await
    }

    /// Deletes a folder. Sub-folders cascade; sessions inside are moved to the
    /// deleted folder's parent so no session is lost.
    pub async fn delete_folder(&self, id: &str) -> AppResult<()> {
        let folder = self.get_folder(id).await?;
        let mut tx = self.pool.begin().await?;
        // Collect the subtree.
        let ids: Vec<String> = sqlx::query_scalar(
            "WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT f.id FROM folders f JOIN sub ON f.parent_id = sub.id)
             SELECT id FROM sub",
        )
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        for fid in &ids {
            sqlx::query("UPDATE sessions SET folder_id = ? WHERE folder_id = ?")
                .bind(&folder.parent_id)
                .bind(fid)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("DELETE FROM folders WHERE id = ?").bind(id).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(())
    }
}
