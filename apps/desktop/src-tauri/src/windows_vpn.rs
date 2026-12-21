//! Windows 上“是否已有其他 VPN 在连接”的检测。
//!
//! 以前用 PowerShell 的 Get-VpnConnection：每次连接都要冷启动一个 PowerShell 并加载 VpnClient 模块，
//! 在慢机器、或卸载 360 后 Windows Defender 重新接管实时扫描时，常常超过连接前检查的 2.5 秒预算，
//! 结果所有连接都被“无法完成系统网络检查”挡住，界面只显示“暂时无法建立连接”。
//! 现在直接调用系统的 RasEnumConnectionsW，不起子进程，几毫秒就返回。

/// RAS 连接的设备类型里，只有 "vpn" 才算 VPN；"pppoe"（宽带拨号）、"modem" 等不算。
const RAS_VPN_DEVICE_TYPE: &str = "vpn";

/// 从 (设备类型, 连接名) 列表里挑出第一个处于连接状态的 VPN 的名字。
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn pick_vpn_connection_name<'a>(
    connections: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> Option<String> {
    connections.into_iter().find_map(|(device_type, entry_name)| {
        if !device_type.trim().eq_ignore_ascii_case(RAS_VPN_DEVICE_TYPE) {
            return None;
        }
        let name = entry_name.trim();
        Some(if name.is_empty() { "未命名 VPN".to_string() } else { name.to_string() })
    })
}

#[cfg(windows)]
fn wide_to_string(value: &[u16]) -> String {
    let end = value.iter().position(|unit| *unit == 0).unwrap_or(value.len());
    String::from_utf16_lossy(&value[..end])
}

/// 列出当前所有 RAS 连接，返回第一个 VPN 的名字；没有 VPN 时返回 None。
#[cfg(windows)]
pub(crate) fn detect_connected_windows_vpn_name() -> Result<Option<String>, String> {
    use windows_sys::Win32::NetworkManagement::Rras::{RasEnumConnectionsW, ERROR_BUFFER_TOO_SMALL, RASCONNW};

    const MAX_ENTRIES: usize = 64;
    let entry_size = std::mem::size_of::<RASCONNW>() as u32;
    let mut capacity = 4usize;
    loop {
        // SAFETY: RASCONNW 是纯 C 结构体，全零是合法初始值。
        let mut entries: Vec<RASCONNW> = vec![unsafe { std::mem::zeroed() }; capacity];
        for entry in entries.iter_mut() {
            entry.dwSize = entry_size;
        }
        let mut buffer_bytes = entry_size * capacity as u32;
        let mut count = 0u32;
        // SAFETY: 缓冲区有 capacity 个已设置 dwSize 的元素，buffer_bytes 与之一致。
        let result = unsafe { RasEnumConnectionsW(entries.as_mut_ptr(), &mut buffer_bytes, &mut count) };
        if result == ERROR_BUFFER_TOO_SMALL && capacity < MAX_ENTRIES {
            let needed = (buffer_bytes / entry_size.max(1)) as usize;
            capacity = needed.max(capacity * 2).min(MAX_ENTRIES);
            continue;
        }
        if result != 0 {
            return Err(format!("RasEnumConnectionsW 返回 {result}"));
        }
        let names: Vec<(String, String)> = entries
            .iter()
            .take((count as usize).min(entries.len()))
            .map(|entry| {
                // RASCONNW 是 packed 结构体，先按值拷出字段再取引用。
                let device_type = entry.szDeviceType;
                let entry_name = entry.szEntryName;
                (wide_to_string(&device_type), wide_to_string(&entry_name))
            })
            .collect();
        return Ok(pick_vpn_connection_name(
            names.iter().map(|(device_type, name)| (device_type.as_str(), name.as_str())),
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::pick_vpn_connection_name;

    #[test]
    fn only_vpn_device_type_counts_as_vpn() {
        assert_eq!(pick_vpn_connection_name([("PPPoE", "宽带连接"), ("modem", "拨号")]), None);
        assert_eq!(
            pick_vpn_connection_name([("PPPoE", "宽带连接"), ("VPN", " 公司 VPN ")]),
            Some("公司 VPN".to_string())
        );
    }

    #[test]
    fn unnamed_vpn_still_reported() {
        assert_eq!(pick_vpn_connection_name([("vpn", "")]), Some("未命名 VPN".to_string()));
    }

    #[test]
    fn no_connections_means_no_vpn() {
        assert_eq!(pick_vpn_connection_name(std::iter::empty()), None);
    }
}
