use anyhow::{Context as _, Result};

const CPU_SECONDS: u32 = 25;
const ADDITIONAL_BYTES: usize = 768 * 1024 * 1024;

#[cfg(target_os = "linux")]
pub(super) fn apply() -> Result<()> {
    let statm = std::fs::read_to_string("/proc/self/statm")?;
    let page_size = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
    let address_space = address_space_limit(&statm, page_size)?;

    for (resource, cap) in [
        (libc::RLIMIT_CPU, libc::rlim_t::from(CPU_SECONDS)),
        (libc::RLIMIT_AS, address_space.try_into()?),
    ] {
        let mut limits = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        if unsafe { libc::getrlimit(resource, &mut limits) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        limits.rlim_cur = limits.rlim_cur.min(cap);
        limits.rlim_max = limits.rlim_max.min(cap);
        if unsafe { libc::setrlimit(resource, &limits) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    Ok(())
}

#[cfg(windows)]
pub(super) fn apply() -> Result<()> {
    use ::windows::{
        Win32::System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
                JOB_OBJECT_LIMIT_PROCESS_TIME, JOBOBJECT_BASIC_LIMIT_INFORMATION,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
                SetInformationJobObject,
            },
            ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX},
            Threading::GetCurrentProcess,
        },
        core::{Owned, PCWSTR},
    };

    const TICKS_PER_SECOND: i64 = 10_000_000;
    let process = unsafe { GetCurrentProcess() };
    let mut memory = PROCESS_MEMORY_COUNTERS_EX::default();
    unsafe {
        GetProcessMemoryInfo(
            process,
            (&raw mut memory).cast(),
            size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
        )?;
    }

    let limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION {
            PerProcessUserTimeLimit: i64::from(CPU_SECONDS) * TICKS_PER_SECOND,
            LimitFlags: JOB_OBJECT_LIMIT_PROCESS_TIME | JOB_OBJECT_LIMIT_PROCESS_MEMORY,
            ..Default::default()
        },
        ProcessMemoryLimit: memory_limit(memory.PrivateUsage)?,
        ..Default::default()
    };
    unsafe {
        let job = Owned::new(CreateJobObjectW(None, PCWSTR::null())?);
        SetInformationJobObject(
            *job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )?;
        AssignProcessToJobObject(*job, process)?;
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn address_space_limit(statm: &str, page_size: libc::c_long) -> Result<usize> {
    let pages = statm
        .split_ascii_whitespace()
        .next()
        .context("Missing PDF worker address space")?
        .parse::<usize>()?;
    let bytes = pages
        .checked_mul(usize::try_from(page_size)?)
        .filter(|&bytes| bytes > 0)
        .context("Invalid PDF worker address space")?;
    memory_limit(bytes)
}

fn memory_limit(current: usize) -> Result<usize> {
    current
        .checked_add(ADDITIONAL_BYTES)
        .context("PDF worker memory limit overflow")
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn large_mappings_leave_the_full_allocation_budget() {
        let statm = "32768 512 128 64 0 32 0\n";
        let cap = address_space_limit(statm, 65_536).unwrap();
        assert_eq!(cap, (2048 + 768) * 1024 * 1024);
    }

    #[test]
    fn invalid_or_overflowing_address_spaces_are_rejected() {
        assert!(address_space_limit("", 4096).is_err());
        assert!(address_space_limit("0", 4096).is_err());
        assert!(address_space_limit("10", -1).is_err());
        assert!(address_space_limit(&usize::MAX.to_string(), 4096).is_err());
        let max_pages = usize::MAX / 4096;
        assert!(address_space_limit(&max_pages.to_string(), 4096).is_err());
    }
}
