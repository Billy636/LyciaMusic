//! Shell-only recycling. Refuse a shell request that has lost its recycle flag.
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use windows::{
    core::{implement, Ref, Result, HRESULT, HSTRING, PCWSTR},
    Win32::{
        Foundation::E_ABORT,
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED,
        },
        UI::Shell::{
            FileOperation, IFileOperation, IFileOperationProgressSink,
            IFileOperationProgressSink_Impl, IShellItem, SHCreateItemFromParsingName,
            FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION,
            FOF_NOERRORUI, FOF_NO_CONNECTED_ELEMENTS, FOF_SILENT, FOF_WANTNUKEWARNING,
            TSF_DELETE_RECYCLE_IF_POSSIBLE,
        },
    },
};

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

pub(super) fn send_to_bin(path: &Path) -> std::result::Result<(), String> {
    // The caller already verified the canonical local path. Do not resolve
    // symlinks again between checking the snapshot and handing it to Shell.
    let raw = path.to_string_lossy();
    let name = HSTRING::from(raw.strip_prefix(r"\\?\").unwrap_or(&raw));
    let metadata = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    let confirmed = Arc::new(AtomicBool::new(false));
    // All shell objects are created and dropped on this blocking worker before
    // balancing the successful CoInitializeEx (including S_FALSE).
    let recycle = || unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _apartment = Apartment;
        let operation: IFileOperation =
            CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
        let item: IShellItem = SHCreateItemFromParsingName(&name, None)?;
        let guard: IFileOperationProgressSink = RecycleGuard {
            confirmed: confirmed.clone(),
            path: path.to_owned(),
            metadata,
        }
        .into();
        operation.SetOperationFlags(
            FOFX_RECYCLEONDELETE
                | FOF_ALLOWUNDO
                | FOF_SILENT
                | FOF_NOERRORUI
                | FOFX_EARLYFAILURE
                | FOF_NO_CONNECTED_ELEMENTS
                | FOF_NOCONFIRMATION
                | FOF_WANTNUKEWARNING,
        )?;
        operation.DeleteItem(&item, &guard)?;
        operation.PerformOperations()?;
        if operation.GetAnyOperationsAborted()?.as_bool() || !confirmed.load(Ordering::Acquire) {
            return Err(windows::core::Error::from_hresult(E_ABORT));
        }
        Ok(())
    };
    recycle().map_err(|error| format!("无法移入回收站，请尝试移动到其他文件夹：{error}"))?;
    match path.try_exists() {
        Ok(false) => Ok(()),
        _ => Err("无法确认文件已移入回收站，请重新扫描".into()),
    }
}

#[implement(IFileOperationProgressSink)]
struct RecycleGuard {
    confirmed: Arc<AtomicBool>,
    path: PathBuf,
    metadata: std::fs::Metadata,
}
type Item<'a> = Ref<'a, IShellItem>;

#[allow(non_snake_case)]
impl IFileOperationProgressSink_Impl for RecycleGuard_Impl {
    fn PreDeleteItem(&self, flags: u32, _: Item) -> Result<()> {
        use std::os::windows::fs::MetadataExt;
        if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0
            || !std::fs::symlink_metadata(&self.path).is_ok_and(|m| {
                m.is_file()
                    && m.file_attributes() & 0x400 == 0
                    && m.len() == self.metadata.len()
                    && m.creation_time() == self.metadata.creation_time()
                    && m.last_write_time() == self.metadata.last_write_time()
            })
        {
            return Err(windows::core::Error::from_hresult(E_ABORT));
        }
        Ok(())
    }
    fn PostDeleteItem(&self, _: u32, _: Item, status: HRESULT, recycled: Item) -> Result<()> {
        status.ok()?;
        if recycled.is_null() {
            return Err(windows::core::Error::from_hresult(E_ABORT));
        }
        self.confirmed.store(true, Ordering::Release);
        Ok(())
    }
    fn StartOperations(&self) -> Result<()> {
        Ok(())
    }
    fn FinishOperations(&self, result: HRESULT) -> Result<()> {
        result.ok()
    }
    fn UpdateProgress(&self, _: u32, _: u32) -> Result<()> {
        Ok(())
    }
    fn ResetTimer(&self) -> Result<()> {
        Ok(())
    }
    fn PauseTimer(&self) -> Result<()> {
        Ok(())
    }
    fn ResumeTimer(&self) -> Result<()> {
        Ok(())
    }
    fn PreRenameItem(&self, _: u32, _: Item, _: &PCWSTR) -> Result<()> {
        Ok(())
    }
    fn PostRenameItem(&self, _: u32, _: Item, _: &PCWSTR, _: HRESULT, _: Item) -> Result<()> {
        Ok(())
    }
    fn PreMoveItem(&self, _: u32, _: Item, _: Item, _: &PCWSTR) -> Result<()> {
        Ok(())
    }
    fn PostMoveItem(
        &self,
        _: u32,
        _: Item,
        _: Item,
        _: &PCWSTR,
        _: HRESULT,
        _: Item,
    ) -> Result<()> {
        Ok(())
    }
    fn PreCopyItem(&self, _: u32, _: Item, _: Item, _: &PCWSTR) -> Result<()> {
        Ok(())
    }
    fn PostCopyItem(
        &self,
        _: u32,
        _: Item,
        _: Item,
        _: &PCWSTR,
        _: HRESULT,
        _: Item,
    ) -> Result<()> {
        Ok(())
    }
    fn PreNewItem(&self, _: u32, _: Item, _: &PCWSTR) -> Result<()> {
        Ok(())
    }
    fn PostNewItem(
        &self,
        _: u32,
        _: Item,
        _: &PCWSTR,
        _: &PCWSTR,
        _: u32,
        _: HRESULT,
        _: Item,
    ) -> Result<()> {
        Ok(())
    }
}
