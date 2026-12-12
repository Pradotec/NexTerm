//! Windows: drags local files out of the window with OLE `DoDragDrop`, using
//! the shell's own data object (CF_HDROP and friends), so Explorer and other
//! apps receive ordinary files.

use std::path::PathBuf;

use windows::core::{implement, HRESULT, HSTRING};
use windows::Win32::Foundation::{DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, S_OK};
use windows::Win32::System::Com::IDataObject;
use windows::Win32::System::Ole::{
    DoDragDrop, IDropSource, IDropSource_Impl, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_NONE,
};
use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    BHID_DataObject, ILCreateFromPathW, ILFree, IShellItemArray, SHCreateShellItemArrayFromIDLists,
};
use windows_core::BOOL;

#[implement(IDropSource)]
struct Source;

impl IDropSource_Impl for Source_Impl {
    fn QueryContinueDrag(&self, escape: BOOL, keys: MODIFIERKEYS_FLAGS) -> HRESULT {
        if escape.as_bool() {
            DRAGDROP_S_CANCEL
        } else if keys.0 & MK_LBUTTON.0 == 0 {
            DRAGDROP_S_DROP
        } else {
            S_OK
        }
    }

    fn GiveFeedback(&self, _effect: DROPEFFECT) -> HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

/// Runs the drag loop (blocks until the drop or cancel). Must be called on
/// the UI thread, which OLE is initialised on. Returns whether files were
/// dropped somewhere that accepted them.
pub fn drag_files(paths: &[PathBuf]) -> windows::core::Result<bool> {
    unsafe {
        let mut pidls: Vec<*const ITEMIDLIST> = Vec::with_capacity(paths.len());
        for p in paths {
            let pidl = ILCreateFromPathW(&HSTRING::from(p.as_os_str()));
            if pidl.is_null() {
                for q in pidls {
                    ILFree(Some(q));
                }
                return Err(windows::core::Error::from_thread());
            }
            pidls.push(pidl);
        }
        let array: windows::core::Result<IShellItemArray> = SHCreateShellItemArrayFromIDLists(&pidls);
        for q in pidls {
            ILFree(Some(q));
        }
        let data: IDataObject = array?.BindToHandler(None, &BHID_DataObject)?;
        let source: IDropSource = Source.into();
        let mut effect = DROPEFFECT_NONE;
        let hr = DoDragDrop(&data, &source, DROPEFFECT_COPY, &mut effect);
        Ok(hr == DRAGDROP_S_DROP && effect != DROPEFFECT_NONE)
    }
}
