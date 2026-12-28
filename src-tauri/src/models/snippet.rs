//! Reusable command snippets. Placeholders like `{{host}}` are stored verbatim
//! and expanded on the frontend from the active session at send time.

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

pub const MAX_SNIPPET_NAME: usize = 200;
pub const MAX_SNIPPET_COMMAND: usize = 16 * 1024;
pub const MAX_SNIPPET_DESCRIPTION: usize = 2000;
pub const MAX_SNIPPET_FOLDER: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    pub id: String,
    pub name: String,
    pub command: String,
    pub description: Option<String>,
    /// Optional free-text grouping (nullable).
    pub folder: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetInput {
    pub name: String,
    pub command: String,
    pub description: Option<String>,
    pub folder: Option<String>,
}

/// Trims an optional field, folds an empty result to `None`, and caps its length.
fn normalize_opt(value: Option<String>, max: usize, label: &str) -> AppResult<Option<String>> {
    match value {
        Some(s) => {
            let s = s.trim();
            if s.is_empty() {
                Ok(None)
            } else if s.chars().count() > max {
                Err(AppError::Validation(format!("snippet {label} is too long")))
            } else {
                Ok(Some(s.to_string()))
            }
        }
        None => Ok(None),
    }
}

impl SnippetInput {
    pub fn validate(&mut self) -> AppResult<()> {
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            return Err(AppError::Validation("snippet name is required".into()));
        }
        if self.name.chars().count() > MAX_SNIPPET_NAME {
            return Err(AppError::Validation("snippet name is too long".into()));
        }
        self.command = self.command.trim().to_string();
        if self.command.is_empty() {
            return Err(AppError::Validation("snippet command is required".into()));
        }
        if self.command.len() > MAX_SNIPPET_COMMAND {
            return Err(AppError::Validation("snippet command is too long".into()));
        }
        self.description = normalize_opt(self.description.take(), MAX_SNIPPET_DESCRIPTION, "description")?;
        self.folder = normalize_opt(self.folder.take(), MAX_SNIPPET_FOLDER, "folder")?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(name: &str, command: &str) -> SnippetInput {
        SnippetInput { name: name.into(), command: command.into(), description: None, folder: None }
    }

    #[test]
    fn trims_and_folds_empty_optionals() {
        let mut s = input("  Restart nginx  ", "  sudo systemctl restart nginx  ");
        s.description = Some("   ".into());
        s.folder = Some("  web  ".into());
        s.validate().unwrap();
        assert_eq!(s.name, "Restart nginx");
        assert_eq!(s.command, "sudo systemctl restart nginx");
        assert_eq!(s.description, None, "blank description folds to None");
        assert_eq!(s.folder.as_deref(), Some("web"));
    }

    #[test]
    fn rejects_empty_name_and_command() {
        assert!(input("   ", "ls").validate().is_err());
        assert!(input("list", "   ").validate().is_err());
    }

    #[test]
    fn enforces_length_caps() {
        assert!(input(&"x".repeat(MAX_SNIPPET_NAME + 1), "ls").validate().is_err());
        assert!(input("big", &"x".repeat(MAX_SNIPPET_COMMAND + 1)).validate().is_err());
    }
}
