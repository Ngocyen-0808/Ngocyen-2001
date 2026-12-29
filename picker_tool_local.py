import sys
import os
import time
import traceback
import json
import requests
import re
import urllib.parse
import datetime
import unicodedata
import concurrent.futures
from PyQt5.QtWidgets import (QApplication, QMainWindow, QWidget, QVBoxLayout,
                             QHBoxLayout, QLabel, QProgressBar, QTextEdit,
                             QPushButton, QListWidget, QAbstractItemView,
                             QListWidgetItem, QMessageBox, QGridLayout, QFrame, QMenu, QLineEdit, QSizePolicy,
                             QStackedWidget, QShortcut, QDialog)
from PyQt5.QtCore import Qt, QThread, pyqtSignal, QObject, QRunnable, QThreadPool, pyqtSlot, QRect, QTimer
from PyQt5.QtGui import QFont, QColor, QKeySequence, QPainter, QCursor

# --- CONSTANTS ---
FLOW_ZONES = [
    "A1", "A2", "A3", "A4",
    "B1", "B2", "B3", "B4", "B5", "FD",
    "EF", "ES123", "STE",
    "HV_DG", "SPP_PP",
    "KHO_E"
]
# Ô gộp: 1 ô Flow nhưng gán nhiều khu cùng lúc
FLOW_ZONE_MEMBERS = {"SPP_PP": ["SPP", "PP"], "HV_DG": ["HV", "DG"], "ES123": ["ES1", "ES2", "ES3"]}
_FLOW_MEMBER_AREAS = [m for ms in FLOW_ZONE_MEMBERS.values() for m in ms]
FLOW_5AM_GROUPS = ["VNVLFPOG0396"]   # Group cho Flow 5AM
# Danh sách Zone cố định
ZONE_CFG_A = {"A1", "A2", "A3", "A4"}
ZONE_CFG_A12 = {"A1", "A2"}
ZONE_CFG_A34 = {"A3", "A4"}

ZONE_CFG_B = {"B1", "B2", "B3", "B4", "B5", "HV", "FD", "DG"}
ZONE_CFG_B2 = {"B2"}
ZONE_CFG_B4 = {"B4"}
ZONE_CFG_B13DF = {"B1", "B3", "DG", "FD"}   # Ô mới: B1+B3+DG+FD

ZONE_CFG_C = {"C1", "C2", "C3", "C4",}
ZONE_CFG_E = {"E1", "E2", "E3", "E4", "TOP", "REP", "FDS", "EF", "STE", "ES1", "ES2", "ES3", "PP", "SPP"}

NORMAL_BLOCKS = [
    "Block A", "Block A 1-2", "Block A 3-4",
    "Block B", "Block B2", "Block B4", "Block B13DF",
    "Block C", "Block E",
    "Block A&B", "Block B&C", "Block A&B&C", "Block A&B&C&E"
]

# Dữ liệu picker + cấu hình lưu tại máy (cạnh file tool)
DATA_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "picker_data.json")
COOKIE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cookie.json")
WMS_HOST = "wms.ssc.shopee.vn"
WFM_HOST = "wfm.ssc.shopee.com"
USER_AGENT = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36")


def remove_accents(input_str):
    s = str(input_str)
    s = unicodedata.normalize('NFD', s)
    s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
    return s.replace('đ', 'd').replace('Đ', 'D')


def get_scale_factor():
    screen = QApplication.primaryScreen().availableGeometry()
    scale_w = screen.width() / 1920.0
    scale_h = screen.height() / 1080.0
    return min(scale_w, scale_h, 1.0)


def get_dynamic_qss(scale):
    f_list = max(10, int(12 * scale))
    f_btn = max(10, int(12 * scale))
    f_input = max(11, int(13 * scale))

    pad_xs = max(2, int(4 * scale))
    pad_small = max(4, int(6 * scale))
    pad_med = max(6, int(10 * scale))

    bg_main = "#CDB7B5"
    bg_card = "#F5F5F5"
    bg_input = "#FFFFFF"
    text_main = "#1E293B"
    text_sub = "#64748B"
    border_color = "#FCE7F3"
    primary = "#3B82F6"
    primary_hover = "#2563EB"
    danger = "#EF4444"
    success = "#10B981"

    return f"""
    QMainWindow {{
        background-color: {bg_main};
        font-family: "Segoe UI", "-apple-system", "BlinkMacSystemFont", "Roboto", "Arial", sans-serif;
    }}
    QLabel {{
        color: {text_main};
    }}

    QScrollBar:vertical {{
        border: none;
        background: transparent;
        width: 8px;
        margin: 0px 0px 0px 0px;
    }}
    QScrollBar::handle:vertical {{
        background: #F9A8D4;
        min-height: 20px;
        border-radius: 4px;
    }}
    QScrollBar::handle:vertical:hover {{
        background: #F472B6;
    }}
    QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical {{
        border: none; background: none; height: 0px;
    }}
    QScrollBar:horizontal {{
        border: none; background: transparent; height: 8px; margin: 0px 0px 0px 0px;
    }}
    QScrollBar::handle:horizontal {{
        background: #F9A8D4; min-width: 20px; border-radius: 4px;
    }}
    QScrollBar::handle:horizontal:hover {{
        background: #F472B6;
    }}
    QScrollBar::add-line:horizontal, QScrollBar::sub-line:horizontal {{
        border: none; background: none; width: 0px;
    }}

    QListWidget {{
        background-color: transparent; color: {text_main}; border: none; outline: none; font-weight: 500; font-size: {f_list}px;
    }}
    QListWidget::item {{
        padding: {pad_small}px {pad_xs}px; border-bottom: 1px solid {border_color}; border-radius: 4px; margin-bottom: 2px; background-color: {bg_card};
    }}
    QListWidget::item:selected {{
        background-color: #FCE7F3; border: 1px solid #FBCFE8; color: #BE185D;
    }}
    QListWidget::item:hover:!selected {{
        background-color: #FFF5F9;
    }}

    QTextEdit, QLineEdit {{
        border: 1px solid #CBD5E1; border-radius: 6px; padding: {pad_small}px; background-color: {bg_input}; color: {text_main}; font-size: {f_input}px;
    }}
    QTextEdit:focus, QLineEdit:focus {{
        border: 1px solid #F472B6; background-color: #FFFFFF;
    }}

    QPushButton {{
        background-color: {bg_input}; color: {text_main}; border: 1px solid #CBD5E1; border-radius: 6px; padding: {pad_med}px {pad_med * 2}px; font-weight: 600; font-size: {f_btn}px;
    }}
    QPushButton:hover {{
        background-color: #FCE7F3; border-color: #FBCFE8; color: #BE185D;
    }}
    QPushButton:pressed {{
        background-color: #FBCFE8;
    }}

    QPushButton#btn_primary {{
        background-color: {primary}; color: white; border: none;
    }}
    QPushButton#btn_primary:hover {{
        background-color: {primary_hover}; color: white;
    }}

    QPushButton#tab_active {{
        background-color: {primary}; color: white; border: none; border-radius: 8px; font-size: {max(11, int(13 * scale))}px; padding: {pad_med}px {pad_med * 3}px;
    }}
    QPushButton#tab_inactive {{
        background-color: transparent; color: {text_sub}; border: 1px solid transparent; border-radius: 8px; font-size: {max(10, int(12 * scale))}px; padding: {pad_med}px {pad_med * 3}px;
    }}
    QPushButton#tab_inactive:hover {{
        background-color: #FCE7F3; color: #BE185D;
    }}

    QPushButton#btn_delete {{
        background-color: #FEF2F2; color: {danger}; border: 1px solid #FECACA;
    }}
    QPushButton#btn_delete:hover {{
        background-color: {danger}; color: white;
    }}

    QProgressBar {{
        border: none; border-radius: 4px; text-align: center; color: transparent; max-height: 6px; background-color: #E2E8F0;
    }}
    QProgressBar::chunk {{
        background-color: {success}; border-radius: 4px;
    }}
    """


def log_uncaught_exceptions(ex_cls, ex, tb):
    text = '{}: {}:\n'.format(ex_cls.__name__, ex)
    text += ''.join(traceback.format_tb(tb))
    print("[CRITICAL ERROR] Hệ thống gặp lỗi nghiêm trọng:")
    print(text)
    QMessageBox.critical(None, 'Lỗi Hệ Thống', f"Ứng dụng gặp lỗi:\n{text}")


sys.excepthook = log_uncaught_exceptions


class WMSUpdateRuleThread(QThread):
    synced = pyqtSignal(bool, str)

    def __init__(self, target_zone, picker_list, config_data, wms_cookie):
        super().__init__()
        self.target_zone = target_zone
        self.picker_list = picker_list
        self.config_data = config_data
        self.wms_cookie = wms_cookie

    def run(self):
        if not self.picker_list:
            return
        if not self.wms_cookie:
            self.synced.emit(False, "chưa có cookie WMS")
            return
        errors = []

        def post_adjust(url, payload):
            try:
                res = requests.post(url, json=payload, headers=headers, timeout=10)
                body = res.json()
                if res.status_code != 200 or body.get("retcode") != 0:
                    errors.append(f"{body.get('message') or res.status_code}")
            except Exception as e:
                errors.append(type(e).__name__)

        headers = {
            "Sec-CH-UA": '"Not(A:Brand";v="99", "Google Chrome";v="133", "Chromium";v="133"',
            "Sec-CH-UA-Mobile": "?0",
            "Sec-CH-UA-Platform": '"Windows"',
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-origin",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
            "Content-Type": "application/json",
            "Cookie": self.wms_cookie
        }

        def do_set_skill(wms_id, rule_id):
            try:
                url_rule = f"https://wms.ssc.shopee.vn/api/v2/apps/process/outbound/pickingrule/get_picking_rule_detail?rule_id={rule_id}&user_id={wms_id}"
                res_rule = requests.get(url_rule, headers=headers, timeout=10).json()
                if res_rule.get("retcode") == 0 and res_rule.get("data"):
                    payload_wms = dict(res_rule["data"])
                    for k in ["id", "whs_id", "min_item_qty_per_mix_task", "simplified_checking", "hide_close_device"]:
                        payload_wms.pop(k, None)
                    payload_wms.update({
                        "user_id": int(wms_id),
                        "rule_id": rule_id,
                        "working_zone_list": []
                    })
                    res_create = requests.post(
                        "https://wms.ssc.shopee.vn/api/v2/apps/process/outbound/pickerskill/create_picker_skill",
                        json=payload_wms, headers=headers, timeout=10).json()
                    print(f"[Skill Update] Rule {rule_id} cho user {wms_id} -> Result: {res_create.get('message')}")
            except Exception as e:
                print(f"[DEBUG][Skill Update] Lỗi API Request: {e}")

        skills_to_set = []
        is_abce = self.target_zone in ["Block A&B&C&E", "Block ABCE"]
        is_flow_zone = self.target_zone in FLOW_ZONES

        for p in self.picker_list:
            wms_id = p.get("wms_id")
            if not wms_id or not str(wms_id).isdigit():
                continue
            if is_abce:
                target_rule = "Pick0021"
            elif is_flow_zone and p.get("urgent") == "Q":
                target_rule = "Pick0025"
            else:
                target_rule = "Pick0024"
            skills_to_set.append((wms_id, target_rule))

        if skills_to_set:
            with concurrent.futures.ThreadPoolExecutor(max_workers=min(10, len(skills_to_set))) as executor:
                futures = [executor.submit(do_set_skill, wid, rid) for wid, rid in skills_to_set]
                concurrent.futures.wait(futures)

        url_mass_adjust = "https://wms.ssc.shopee.vn/api/v2/apps/process/outbound/pickingrule/mass_adjust_staff_picking_rule"
        is_flow = self.target_zone in FLOW_ZONES
        is_none = self.target_zone == ""

        is_day_shift = self.config_data.get("DayShift", True)
        normal_channels = ["50011", "50021", "50032"] if is_day_shift else ["50011", "50021", "50032","50057"]

        if self.target_zone == "KHO_E":
            groups = {}
            for p in self.picker_list:
                grp = p.get("kho_e_group", "VNVLFPOG0211")
                if grp not in groups:
                    groups[grp] = []
                groups[grp].append(p["user_id"])

            for grp, staff_ids in groups.items():
                if not staff_ids: continue
                payload = {
                    "checkbox_bit_set": 61,
                    "zone_id_list": ["SA4"],
                    "zone_hard_restrict": 1,
                    "zone_hard_restrict_apply_urgent": 1,
                    "channel_id_list": normal_channels,
                    "channel_hard_restrict": 1,
                    "channel_hard_restrict_apply_urgent": 1,
                    "shop_id_list": [],
                    "shop_hard_restrict": 0,
                    "shop_hard_restrict_apply_urgent": 0,
                    "cross_zone_level": 0,
                    "cross_zone_control": 0,
                    "preferred_area_level": 0,
                    "staff_id_list": staff_ids,
                    "flow_pick_working_zone_list": ["E1", "E2", "E3", "E4", "REP", "EF", "STE", "ES1"],
                    "flow_pick_order_group_id_list": [grp],
                    "dynamic_wave_order_group_id_list": [-1]
                }
                post_adjust(url_mass_adjust, payload)
            self.synced.emit(not errors, "; ".join(errors))
            return

        normal_zones = set()
        if not is_flow and not is_none:
            if self.target_zone == "Block A":
                normal_zones.update(ZONE_CFG_A)
            elif self.target_zone == "Block A 1-2":
                normal_zones.update(ZONE_CFG_A12)
            elif self.target_zone == "Block A 3-4":
                normal_zones.update(ZONE_CFG_A34)
            elif self.target_zone == "Block B":
                normal_zones.update(ZONE_CFG_B)
            elif self.target_zone == "Block B2":
                normal_zones.update(ZONE_CFG_B2)
            elif self.target_zone == "Block B4":
                normal_zones.update(ZONE_CFG_B4)
            elif self.target_zone == "Block B13DF":
                normal_zones.update(ZONE_CFG_B13DF)
            elif self.target_zone == "Block C":
                normal_zones.update(ZONE_CFG_C)
            elif self.target_zone == "Block E":
                normal_zones.update(ZONE_CFG_E)
            elif self.target_zone == "Block A&B":
                normal_zones.update(ZONE_CFG_A | ZONE_CFG_B)
            elif self.target_zone == "Block B&C":
                normal_zones.update(ZONE_CFG_B | ZONE_CFG_C)
            elif self.target_zone == "Block A&B&C":
                normal_zones.update(ZONE_CFG_A | ZONE_CFG_B | ZONE_CFG_C)
            elif self.target_zone in ["Block A&B&C&E", "Block ABCE"]:
                normal_zones.update(ZONE_CFG_A | ZONE_CFG_B | ZONE_CFG_C | ZONE_CFG_E)

        dynamic_wave_map = {
            "Block A&B": [-1],
            "Block B&C": [-1],
            "Block A&B&C": [-1],
            "Block A&B&C&E": [3261,3290,3292,4004,4005,4006,4034,4035,4036,4037,4038],
            "Block ABCE": [3261,3290,3292,4004,4005,4006,4034,4035,4036,4037,4038]
        }
        dynamic_wave_ids = dynamic_wave_map.get(self.target_zone, [-1])

        def do_post(staff_ids, zone_ids, flow_work_zones, channel_ids, group_ids, role_name=""):
            if not staff_ids: return
            payload = {
                "checkbox_bit_set": 61,
                "zone_hard_restrict": 1,
                "zone_hard_restrict_apply_urgent": 1,
                "channel_hard_restrict": 1,
                "channel_hard_restrict_apply_urgent": 1,
                "shop_id_list": [],
                "shop_hard_restrict": 0,
                "shop_hard_restrict_apply_urgent": 0,
                "cross_zone_level": 0,
                "cross_zone_control": 0,
                "preferred_area_level": 0,
                "staff_id_list": staff_ids,
                "zone_id_list": zone_ids,
                "flow_pick_working_zone_list": flow_work_zones,
                "channel_id_list": channel_ids,
                "flow_pick_order_group_id_list": group_ids,
                "dynamic_wave_order_group_id_list": dynamic_wave_ids
            }
            post_adjust(url_mass_adjust, payload)

        urgent_all_staff = [p["user_id"] for p in self.picker_list if p.get("urgent") == "Y"]
        urgent_ahm_staff = [p["user_id"] for p in self.picker_list if p.get("urgent") == "A"]
        urgent_sdd_staff = [p["user_id"] for p in self.picker_list if p.get("urgent") == "S"]
        urgent_ndd_staff = [p["user_id"] for p in self.picker_list if p.get("urgent") == "V"]
        normal_staff = [p["user_id"] for p in self.picker_list if p.get("urgent") in ["N", "", None]]

        if is_none:
            all_staff = urgent_all_staff + urgent_ahm_staff + urgent_sdd_staff + urgent_ndd_staff + normal_staff
            do_post(all_staff, ["SA4"], ["SA4"], normal_channels, ["VNVLFPOG0053"], "Unassigned Staff")
        elif is_flow:
            flow_ssaq_staff = [p["user_id"] for p in self.picker_list if p.get("urgent") == "Q"]
            flow_normal_staff = [p["user_id"] for p in self.picker_list if p.get("urgent") not in ("Q", "F")]
            flow_5am_staff = [p["user_id"] for p in self.picker_list if p.get("urgent") == "F"]
            do_post(
                flow_normal_staff,
                ["SA4"],
                FLOW_ZONE_MEMBERS.get(self.target_zone, [self.target_zone]),
                normal_channels,
                ["VNVLFPOG0189", "VNVLFPOG0134"],
                "Flow Normal"
            )
            do_post(
                flow_ssaq_staff,
                ["SA4"],
                FLOW_ZONE_MEMBERS.get(self.target_zone, [self.target_zone]),
                ["50011", "50021", "50032"],
                ["VNVLFPOG0387", "VNVLFPOG0391"],
                "Flow IntraNDD"
            )
            do_post(
                flow_5am_staff,
                ["SA4"],
                FLOW_ZONE_MEMBERS.get(self.target_zone, [self.target_zone]),
                normal_channels,
                FLOW_5AM_GROUPS,
                "Flow 5AM"
            )
        else:
            target_z_list = list(normal_zones) if normal_zones else ["SA4"]
            do_post(normal_staff, target_z_list, ["SA4"], normal_channels, ["VNVLFPOG0053"], "Normal Staff")
            do_post(urgent_all_staff, target_z_list, ["SA4"], ["50033", "50044", "50051"], ["VNVLFPOG0053"],
                    "Express All")
            do_post(urgent_ahm_staff, target_z_list, ["SA4"], ["50033", "50044"], ["VNVLFPOG0053"], "AHM Staff")
            do_post(urgent_sdd_staff, target_z_list, ["SA4"], ["50051"], ["VNVLFPOG0053"], "SDD Staff")
            do_post(urgent_ndd_staff, target_z_list, ["SA4"], ["50057"], ["VNVLFPOG0053"], "NDD Staff")

        self.synced.emit(not errors, "; ".join(errors))


class FetchTasksThread(QThread):
    tasks_fetched = pyqtSignal(dict)

    def __init__(self, wms_cookie, config_data):
        super().__init__()
        self.wms_cookie = wms_cookie
        self.config_data = config_data

    def run(self):
        if not self.wms_cookie:
            self.tasks_fetched.emit({})
            return

        counts = {block: {"normal": 0, "ahm": 0, "sdd": 0, "ndd": 0, "oth": 0} for block in NORMAL_BLOCKS}

        is_day_shift = self.config_data.get("DayShift", True)

        now = datetime.datetime.now()
        start_date = now - datetime.timedelta(days=6)
        start_dt = start_date.replace(hour=0, minute=0, second=0, microsecond=0)
        end_dt = now.replace(hour=23, minute=59, second=59, microsecond=0)
        start_ts = int(start_dt.timestamp())
        end_ts = int(end_dt.timestamp())

        headers = {
            "Sec-CH-UA": '"Not(A:Brand";v="99", "Google Chrome";v="133", "Chromium";v="133"',
            "Sec-CH-UA-Mobile": "?0",
            "Sec-CH-UA-Platform": '"Windows"',
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-origin",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
            "Content-Type": "application/json",
            "Cookie": self.wms_cookie
        }
        url = "https://wms.ssc.shopee.vn/api/v2/apps/process/taskcenter/pickingtask/search_sales_sub_picking_task"

        all_tasks = []
        pageno = 1

        try:
            while True:
                payload = {
                    "start_time": start_ts,
                    "end_time": end_ts,
                    "status": 0,
                    "paperless": 1,
                    "is_add_picking": 0,
                    "fulfillment_chain_dest_zone_list": [],
                    "pageno": pageno,
                    "count": 200
                }

                res = requests.post(url, json=payload, headers=headers, timeout=10)
                if res.status_code != 200: break

                data = res.json().get("data", {})
                batch_list = data.get("list", [])
                total = data.get("total", 0)

                if batch_list:
                    all_tasks.extend(batch_list)

                if not batch_list or (pageno * 200) >= total:
                    break
                pageno += 1

            for task in all_tasks:
                channels = set(str(c) for c in task.get("channel_id_list", []))
                has_ahm = bool(channels & {"50033", "50044"})
                has_sdd = bool(channels & {"50051"})
                has_50057 = "50057" in channels
                has_50021 = "50021" in channels
                has_normal = bool(channels - {"50033", "50044", "50051", "50057", "50021"})

                other_special = sum([has_ahm, has_sdd])

                if has_50021:
                    # 50021 luôn tính vào NDD (Tên lửa) nếu không lẫn với AHM/SDD/Normal/50057
                    if not has_ahm and not has_sdd and not has_normal and not has_50057:
                        task_type = "ndd"
                    else:
                        task_type = "oth"
                elif has_50057:
                    if not has_ahm and not has_sdd and not has_normal:
                        task_type = "ndd"
                    elif is_day_shift and not has_ahm and not has_sdd and has_normal:
                        task_type = "normal"
                    else:
                        task_type = "oth"
                else:
                    if other_special > 1:
                        task_type = "oth"
                    elif has_ahm:
                        task_type = "ahm"
                    elif has_sdd:
                        task_type = "sdd"
                    else:
                        task_type = "normal"

                z_str = task.get("zone_list", "")
                t_zones = set([z.strip() for z in z_str.split(",") if z.strip()])

                has_a = bool(t_zones & ZONE_CFG_A)
                has_b = bool(t_zones & ZONE_CFG_B)
                has_c = bool(t_zones & ZONE_CFG_C)
                has_e = bool(t_zones & ZONE_CFG_E)

                if has_e and (has_a or has_b or has_c):
                    counts["Block A&B&C&E"][task_type] += 1
                elif (has_a and has_b and has_c) or (has_a and has_c):
                    counts["Block A&B&C"][task_type] += 1
                elif has_a and has_b:
                    counts["Block A&B"][task_type] += 1
                elif has_b and has_c:
                    counts["Block B&C"][task_type] += 1
                elif has_a:
                    in_a12 = bool(t_zones & ZONE_CFG_A12)
                    in_a34 = bool(t_zones & ZONE_CFG_A34)
                    if in_a12 and in_a34:
                        counts["Block A"][task_type] += 1
                    elif in_a12:
                        counts["Block A 1-2"][task_type] += 1
                    elif in_a34:
                        counts["Block A 3-4"][task_type] += 1
                    else:
                        counts["Block A"][task_type] += 1
                elif has_b:
                    in_b2 = bool(t_zones & ZONE_CFG_B2)
                    in_b4 = bool(t_zones & ZONE_CFG_B4)
                    other_b = bool(t_zones & (ZONE_CFG_B - ZONE_CFG_B2 - ZONE_CFG_B4))
                    if in_b2 and not in_b4 and not other_b:
                        counts["Block B2"][task_type] += 1
                    elif in_b4 and not in_b2 and not other_b:
                        counts["Block B4"][task_type] += 1
                    elif not (t_zones & (ZONE_CFG_B - ZONE_CFG_B13DF)):
                        counts["Block B13DF"][task_type] += 1
                    else:
                        counts["Block B"][task_type] += 1
                elif has_c:
                    counts["Block C"][task_type] += 1
                elif has_e:
                    counts["Block E"][task_type] += 1

            self.tasks_fetched.emit(counts)
        except Exception as e:
            print(f"[DEBUG][WMS Tasks] Exception: {e}")
            self.tasks_fetched.emit({})


class FetchDynamicTasksThread(QThread):
    tasks_fetched = pyqtSignal(dict)

    def __init__(self, wms_cookie, config_data):
        super().__init__()
        self.wms_cookie = wms_cookie
        self.config_data = config_data

    def run(self):
        if not self.wms_cookie:
            self.tasks_fetched.emit({})
            return

        counts = {block: {"normal": set(), "ahm": 0, "sdd": 0, "ndd": 0, "oth": 0} for block in NORMAL_BLOCKS}

        is_day_shift = self.config_data.get("DayShift", True)

        headers = {
            "Sec-CH-UA": '"Not(A:Brand";v="99", "Google Chrome";v="133", "Chromium";v="133"',
            "Sec-CH-UA-Mobile": "?0",
            "Sec-CH-UA-Platform": '"Windows"',
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-origin",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
            "Content-Type": "application/json",
            "Cookie": self.wms_cookie
        }
        url = "https://wms.ssc.shopee.vn/api/v2/apps/process/taskcenter/virtual_pickingtask/search_sales_sub_picking_task"

        pageno = 1
        try:
            while True:
                payload = {
                    "fulfillment_chain_dest_zone_list": [],
                    "pageno": pageno,
                    "count": 200
                }

                res = requests.post(url, json=payload, headers=headers, timeout=10)
                if res.status_code != 200: break

                data = res.json().get("data", {})
                batch_list = data.get("list", [])
                total = data.get("total", 0)

                for task in batch_list:
                    channels = set(str(c) for c in task.get("channel_id_list", []))
                    has_ahm = bool(channels & {"50033", "50044"})
                    has_sdd = bool(channels & {"50051"})
                    has_ndd = bool(channels & {"50057"})
                    has_normal = bool(channels - {"50033", "50044", "50051", "50057"})

                    other_special = sum([has_ahm, has_sdd])

                    if has_ndd:
                        if not has_ahm and not has_sdd and not has_normal:
                            task_type = "ndd"
                        elif is_day_shift and not has_ahm and not has_sdd and has_normal:
                            task_type = "normal"
                        else:
                            task_type = "oth"
                    else:
                        if other_special > 1:
                            task_type = "oth"
                        elif has_ahm:
                            task_type = "ahm"
                        elif has_sdd:
                            task_type = "sdd"
                        else:
                            task_type = "normal"

                    pickup_id = task.get("pickup_id")

                    if task_type == "normal" and not pickup_id:
                        continue

                    z_str = task.get("zone_list", "")
                    t_zones = set([z.strip() for z in z_str.split(",") if z.strip()])

                    has_a = bool(t_zones & ZONE_CFG_A)
                    has_b = bool(t_zones & ZONE_CFG_B)
                    has_c = bool(t_zones & ZONE_CFG_C)
                    has_e = bool(t_zones & ZONE_CFG_E)

                    def record_task(block_key):
                        if task_type == "normal":
                            counts[block_key]["normal"].add(pickup_id)
                        else:
                            counts[block_key][task_type] += 1

                    if has_e and (has_a or has_b or has_c):
                        record_task("Block A&B&C&E")
                    elif (has_a and has_b and has_c) or (has_a and has_c):
                        record_task("Block A&B&C")
                    elif has_a and has_b:
                        record_task("Block A&B")
                    elif has_b and has_c:
                        record_task("Block B&C")
                    elif has_a:
                        in_a12 = bool(t_zones & ZONE_CFG_A12)
                        in_a34 = bool(t_zones & ZONE_CFG_A34)
                        if in_a12 and in_a34:
                            record_task("Block A")
                        elif in_a12:
                            record_task("Block A 1-2")
                        elif in_a34:
                            record_task("Block A 3-4")
                        else:
                            record_task("Block A")
                    elif has_b:
                        in_b2 = bool(t_zones & ZONE_CFG_B2)
                        in_b4 = bool(t_zones & ZONE_CFG_B4)
                        other_b = bool(t_zones & (ZONE_CFG_B - ZONE_CFG_B2 - ZONE_CFG_B4))
                        if in_b2 and not in_b4 and not other_b:
                            record_task("Block B2")
                        elif in_b4 and not in_b2 and not other_b:
                            record_task("Block B4")
                        elif not (t_zones & (ZONE_CFG_B - ZONE_CFG_B13DF)):
                            record_task("Block B13DF")
                        else:
                            record_task("Block B")
                    elif has_c:
                        record_task("Block C")
                    elif has_e:
                        record_task("Block E")

                if not batch_list or (pageno * 200) >= total:
                    break
                pageno += 1

            final_counts = {
                k: {
                    "normal": len(v["normal"]),
                    "ahm": v["ahm"],
                    "sdd": v["sdd"],
                    "ndd": v["ndd"],
                    "oth": v["oth"]
                } for k, v in counts.items()
            }
            self.tasks_fetched.emit(final_counts)

        except Exception as e:
            print(f"[DEBUG][Dynamic Tasks] Exception: {e}")
            self.tasks_fetched.emit({})


class FetchFlowTasksThread(QThread):
    tasks_fetched = pyqtSignal(dict)

    def __init__(self, wms_cookie, config_data):
        super().__init__()
        self.wms_cookie = wms_cookie
        self.config_data = config_data

    def run(self):
        if not self.wms_cookie:
            self.tasks_fetched.emit({})
            return

        headers = {
            "Sec-CH-UA": '"Not(A:Brand";v="99", "Google Chrome";v="133", "Chromium";v="133"',
            "Sec-CH-UA-Mobile": "?0",
            "Sec-CH-UA-Platform": '"Windows"',
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-origin",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
            "Cookie": self.wms_cookie
        }

        flow_counts = {zone: 0 for zone in FLOW_ZONES + _FLOW_MEMBER_AREAS}
        ssaq_counts = {zone: 0 for zone in FLOW_ZONES + _FLOW_MEMBER_AREAS}
        am5_counts = {zone: 0 for zone in FLOW_ZONES + _FLOW_MEMBER_AREAS}
        kho_e_counts = {"PT_N": 0, "PT_Q": 0, "TV": 0, "MGTL": 0, "GD": 0}

        def fetch_group(group_id, target_dict):
            url = f"https://wms.ssc.shopee.vn/api/v2/apps/process/flowpicking/get_progress_monitoring_stats?group_id={group_id}&area_dimension_type=1&efficiency_ratio=2"
            try:
                res = requests.get(url, headers=headers, timeout=10)
                if res.status_code == 200:
                    data = res.json().get("data", {}).get("area_stat_list", [])
                    for item in data:
                        if item.get("is_total") == 0 and item.get("area_name"):
                            area_name = item.get("area_name")
                            order_qty = item.get("order_qty", 0)
                            if area_name in target_dict:
                                target_dict[area_name] += order_qty
            except Exception:
                pass

        def fetch_group_total(group_id, key):
            url = f"https://wms.ssc.shopee.vn/api/v2/apps/process/flowpicking/get_progress_monitoring_stats?group_id={group_id}&area_dimension_type=1&efficiency_ratio=2"
            try:
                res = requests.get(url, headers=headers, timeout=10)
                if res.status_code == 200:
                    data = res.json().get("data", {}).get("area_stat_list", [])
                    for item in data:
                        if item.get("is_total") == 1:
                            kho_e_counts[key] = item.get("order_qty", 0)
                            break
            except Exception:
                pass

        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as executor:
            f1 = executor.submit(fetch_group, "VNVLFPOG0189", flow_counts)
            f1b = executor.submit(fetch_group, "VNVLFPOG0134", flow_counts)    # Flow thường (nhóm 134)
            f2 = executor.submit(fetch_group, "VNVLFPOG0387", ssaq_counts)
            f2b = executor.submit(fetch_group, "VNVLFPOG0391", ssaq_counts)    # IntraNDD (nhóm 391)
            f_5am = [executor.submit(fetch_group, g, am5_counts) for g in FLOW_5AM_GROUPS]
            f3 = executor.submit(fetch_group_total, "VNVLFPOG0211", "PT_N")
            f4 = executor.submit(fetch_group_total, "VNVLFPOG0219", "PT_Q")
            f5 = executor.submit(fetch_group_total, "VNVLFPOG0220", "TV")
            f6 = executor.submit(fetch_group_total, "VNVLFPOG0221", "MGTL")
            f7 = executor.submit(fetch_group_total, "VNVLFPOG0222", "GD")


            concurrent.futures.wait([f1, f1b, f2, f2b, f3, f4, f5, f6, f7] + f_5am)

        for _d in (flow_counts, ssaq_counts, am5_counts):
            for _gz, _members in FLOW_ZONE_MEMBERS.items():
                _d[_gz] = sum(_d.get(m, 0) for m in _members)

        self.tasks_fetched.emit({"normal": flow_counts, "ssaq": ssaq_counts, "am5": am5_counts, "kho_e": kho_e_counts})


class LocalStore:
    """Thay cho Firebase: đọc/ghi picker_data.json."""
    FIELDS = ("wms_id", "name", "sex", "color", "block", "urgent", "kho_e_group", "kho_e_label")

    def __init__(self, path=DATA_FILE):
        self.path = path

    def load(self):
        if not os.path.exists(self.path):
            return {"pickers": {}, "config": {}}
        with open(self.path, encoding="utf-8-sig") as f:
            data = json.load(f) or {}
        data["pickers"] = data.get("pickers") or {}
        data["config"] = data.get("config") or {}
        return data

    def update(self, action, data=None, user_id=None):
        try:
            db = self.load()  # file hỏng thì dừng tại đây, không ghi đè
            if isinstance(db["pickers"], list):
                db["pickers"] = {str(i): v for i, v in enumerate(db["pickers"]) if v is not None}
            if action == "PUT" and data and data.get("user_id"):
                row = {k: data.get(k, "") for k in self.FIELDS}
                row["color"] = row["color"] or "#1E293B"
                row["urgent"] = row["urgent"] or "N"
                db["pickers"][str(data["user_id"])] = row
            elif action == "PUT_CONFIG" and data:
                db["config"] = dict(data)
            elif action == "DELETE" and user_id:
                db["pickers"].pop(str(user_id), None)
            tmp = self.path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(db, f, ensure_ascii=False, indent=2)
            os.replace(tmp, self.path)
        except Exception as e:
            print(f"[DEBUG][LocalStore] Lỗi lưu dữ liệu: {e}")
            QMessageBox.warning(None, "Lỗi lưu dữ liệu", f"Không ghi được {self.path}\n{e}")


class CookieJar:
    """Cookie dán tay, lưu ở cookie.json trên máy."""

    def __init__(self):
        try:
            with open(COOKIE_FILE, encoding="utf-8") as f:
                self.cookies = json.load(f)
        except (OSError, ValueError):
            self.cookies = {}

    def header(self, host):
        return self.cookies.get(host, "")

    def save(self, host, text):
        text = text.strip()
        if text.lower().startswith("cookie:"):
            text = text[7:].strip()
        if not text:
            return  # để trống = giữ cookie cũ
        self.cookies[host] = text
        try:
            with open(COOKIE_FILE, "w", encoding="utf-8") as f:
                json.dump(self.cookies, f)
        except OSError as e:
            print(f"[DEBUG][Cookie] Không lưu được: {type(e).__name__}")


class LoginDialog(QDialog):
    def __init__(self, jar, parent=None):
        super().__init__(parent)
        self.jar = jar
        self.setWindowTitle("Dán cookie")
        self.resize(600, 180)
        layout = QVBoxLayout(self)
        self.inputs = {}
        for title, host in (("Cookie WMS (điều người)", WMS_HOST), ("Cookie WFM (thêm người)", WFM_HOST)):
            layout.addWidget(QLabel(title))
            line = QLineEdit()
            line.setEchoMode(QLineEdit.Password)
            line.setPlaceholderText("Để trống nếu giữ cookie cũ")
            layout.addWidget(line)
            self.inputs[host] = line
        btn = QPushButton("Lưu")
        btn.clicked.connect(self.finish)
        layout.addWidget(btn)

    def finish(self):
        for host, line in self.inputs.items():
            self.jar.save(host, line.text())
        self.accept()


class CheckSessionThread(QThread):
    checked = pyqtSignal(bool, bool)

    def __init__(self, wfm_cookie, wms_cookie):
        super().__init__()
        self.wfm_cookie = wfm_cookie
        self.wms_cookie = wms_cookie

    @staticmethod
    def _ok(url, payload, cookie):
        if not cookie:
            return False
        try:
            headers = {"Content-Type": "application/json", "User-Agent": USER_AGENT, "Cookie": cookie}
            res = requests.post(url, json=payload, headers=headers, timeout=10)
            return res.status_code == 200 and res.json().get("retcode") == 0
        except Exception as e:
            print(f"[DEBUG][Session] {type(e).__name__}")
            return False

    def run(self):
        wfm = self._ok(f"https://{WFM_HOST}/api/apps/labor/staff/search_staff_v2",
                       {"wms_user_id_list_str": "000000", "pageno": 1, "count": 1}, self.wfm_cookie)
        wms = self._ok(f"https://{WMS_HOST}/api/v2/apps/process/taskcenter/virtual_pickingtask/search_sales_sub_picking_task",
                       {"fulfillment_chain_dest_zone_list": [], "pageno": 1, "count": 1}, self.wms_cookie)
        self.checked.emit(wfm, wms)


class ProcessApiThread(QThread):
    result_ready = pyqtSignal(object)
    lookup_failed = pyqtSignal(str)

    def __init__(self, raw_text, wfm_cookie, wms_cookie):
        super().__init__()
        self.raw_text = raw_text
        self.wfm_cookie = wfm_cookie
        self.wms_cookie = wms_cookie

    def run(self):
        id_list = [x.strip() for x in re.split(r'[\s,]+', self.raw_text) if x.strip()]
        if not id_list: return

        headers_wfm = {
            "Sec-CH-UA": '"Not(A:Brand";v="99", "Google Chrome";v="133", "Chromium";v="133"',
            "Sec-CH-UA-Mobile": "?0",
            "Sec-CH-UA-Platform": '"Windows"',
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-origin",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
            "Content-Type": "application/json",
            "Cookie": self.wfm_cookie
        }

        headers_wms = headers_wfm.copy()
        headers_wms["Cookie"] = self.wms_cookie

        for scanned_id in id_list:
            emp_userid = None
            emp_wmsid = ""

            if re.match(r'^\d{6}$', scanned_id):
                emp_wmsid = scanned_id
                url_search = "https://wfm.ssc.shopee.com/api/apps/labor/staff/search_staff_v2"
                payload_search = {"wms_user_id_list_str": scanned_id, "pageno": 1, "count": 20}
                try:
                    res_search = requests.post(url_search, json=payload_search, headers=headers_wfm, timeout=10).json()
                    if res_search.get("retcode") == 0 and res_search.get("data") and res_search["data"].get("list"):
                        emp_userid = res_search["data"]["list"][0].get("staff_no")
                except Exception as e:
                    print(f"Error fetching UserID from WMS ID: {e}")
            elif re.match(r'^[Ss]\d{6}$', scanned_id):
                emp_userid = scanned_id.upper()
            else:
                continue

            if not emp_userid:
                self.lookup_failed.emit(scanned_id)
                continue

            emp_name = "Không xác định"
            emp_sex = ""
            emp_email = ""
            contract_type = 0
            color_tag = "#1E293B"
            reporting_warehouse = "VNVL"

            try:
                url_detail = f"https://wfm.ssc.shopee.com/api/apps/labor/staff/get_staff_detail?staff_no={emp_userid}"
                res_detail = requests.get(url_detail, headers=headers_wfm, timeout=10).json()

                if res_detail.get("retcode") == 0 and res_detail.get("data") and res_detail["data"].get("item"):
                    item = res_detail["data"]["item"]
                    raw_name = item.get("staff_name", "Không xác định")
                    emp_email = item.get("staff_email", "")
                    wms_uid = item.get("wms_user_id")
                    if wms_uid:
                        emp_wmsid = str(wms_uid)

                    contract_type = item.get("contract_type", 0)
                    gender_code = item.get("gender", 0)
                    reporting_warehouse = item.get("reporting_warehouse", "VNVL")

                    if gender_code == 1:
                        emp_sex = "Nam"
                    elif gender_code == 2:
                        emp_sex = "Nữ"
                    else:
                        emp_sex = "Unknown"

                    if contract_type in [8, 9, 11]:
                        color_tag = "#1E293B"
                    else:
                        if gender_code == 1:
                            color_tag = "#2563EB"
                        elif gender_code == 2:
                            color_tag = "#DB2777"
                        else:
                            color_tag = "#1E293B"

                    if raw_name and raw_name.startswith("********"):
                        match = re.search(r'\*\*\*\*\*\*\*\*(?:&|\\u0026).*?(?:&|\\u0026)(.*)', raw_name)
                        if match:
                            encrypt_data = match.group(1)
                            pii_url = "https://wfm.ssc.shopee.com/api/apps/pii/get_pii_data"
                            try:
                                pii_res = requests.post(pii_url, json={"encrypt_data": encrypt_data},
                                                        headers=headers_wfm, timeout=10).json()
                                if pii_res.get("retcode") == 0 and pii_res.get("data"):
                                    emp_name = pii_res["data"].get("decrypt_data", raw_name)
                                else:
                                    emp_name = raw_name
                            except Exception:
                                emp_name = raw_name
                        else:
                            emp_name = raw_name
                    else:
                        emp_name = raw_name

                    if reporting_warehouse != "VNVL":
                        emp_name = f"⚠️ [KHO: {reporting_warehouse}] {emp_name}"

            except Exception as e:
                print(f"Error fetching Staff Detail: {e}")

            if emp_name == "Không xác định":
                self.lookup_failed.emit(scanned_id)
                continue

            if self.wms_cookie and emp_wmsid.isdigit():
                try:
                    url_rule = f"https://wms.ssc.shopee.vn/api/v2/apps/process/outbound/pickingrule/get_picking_rule_detail?rule_id=Pick0024&user_id={emp_wmsid}"
                    res_rule = requests.get(url_rule, headers=headers_wms, timeout=10).json()
                    if res_rule.get("retcode") == 0 and res_rule.get("data"):
                        payload_wms = dict(res_rule["data"])
                        for k in ["id", "whs_id", "min_item_qty_per_mix_task", "simplified_checking",
                                  "hide_close_device"]:
                            payload_wms.pop(k, None)
                        payload_wms.update({"user_id": int(emp_wmsid), "rule_id": "Pick0024", "user_email": emp_email,
                                            "email": emp_email, "working_zone_list": []})
                        requests.post(
                            "https://wms.ssc.shopee.vn/api/v2/apps/process/outbound/pickerskill/create_picker_skill",
                            json=payload_wms, headers=headers_wms, timeout=10)
                except Exception as e:
                    print(f"Error auto-assigning WMS Pick0024 skill: {e}")

            result = {
                "name": emp_name,
                "wms_id": emp_wmsid,
                "user_id": emp_userid,
                "sex": emp_sex,
                "color": color_tag,
                "block": "",
                "urgent": "N"
            }
            self.result_ready.emit(result)


class ScanTextEdit(QTextEdit):
    enter_pressed = pyqtSignal(str)

    def keyPressEvent(self, event):
        if event.key() in (Qt.Key_Return, Qt.Key_Enter) and not (event.modifiers() & Qt.ShiftModifier):
            txt = self.toPlainText()
            self.enter_pressed.emit(txt)
            return
        super().keyPressEvent(event)


class ZoneListWidget(QListWidget):
    items_dropped_signal = pyqtSignal(str, list)

    def __init__(self, zone_id, scale=1.0, watermark_text=None, parent=None):
        super().__init__(parent)
        self.zone_id = zone_id
        self.scale = scale
        display_title = zone_id
        self.watermark_text = watermark_text if watermark_text else (display_title if display_title else "CHỜ XỬ LÝ")

        self.setAcceptDrops(True)
        self.setDragEnabled(True)
        self.setSelectionMode(QAbstractItemView.ExtendedSelection)
        self.setDragDropMode(QAbstractItemView.DragDrop)
        self.setDefaultDropAction(Qt.MoveAction)
        self.setMinimumHeight(0)

    def paintEvent(self, event):
        super().paintEvent(event)
        painter = QPainter(self.viewport())
        painter.setRenderHint(QPainter.Antialiasing)

        font_size = max(40, int(80 * self.scale))
        if len(self.watermark_text) >= 4:
            font_size = max(24, int(45 * self.scale))

        font = QFont("Segoe UI", font_size, QFont.Bold)
        painter.setFont(font)
        color = QColor(148, 163, 184, 50)
        painter.setPen(color)
        text = self.watermark_text
        painter.drawText(self.viewport().rect(), Qt.AlignCenter | Qt.TextWordWrap, text)
        painter.end()

    def dropEvent(self, event):
        source = event.source()
        if source == self or not isinstance(source, QListWidget):
            super().dropEvent(event)
            return

        row = self.indexAt(event.pos()).row()
        if row == -1: row = self.count()

        kho_e_grp = None
        kho_e_urg = "N"
        kho_e_lbl = ""

        if self.zone_id == "KHO_E":
            menu = QMenu(self)
            a1 = menu.addAction("📦 Phú Thái - Normal")
            a2 = menu.addAction("🚀 Phú Thái - NDD")
            a3 = menu.addAction("📦 Tivi")
            a4 = menu.addAction("📦 MGTL")
            a5 = menu.addAction("📦 Gia Dụng")

            act = menu.exec_(QCursor.pos())
            if not act:
                event.ignore()
                return

            if act == a1:
                kho_e_grp, kho_e_urg, kho_e_lbl = "VNVLFPOG0211", "N", "PT-N"
            elif act == a2:
                kho_e_grp, kho_e_urg, kho_e_lbl = "VNVLFPOG0219", "Q", "PT-Q"
            elif act == a3:
                kho_e_grp, kho_e_urg, kho_e_lbl = "VNVLFPOG0220", "N", "TV"
            elif act == a4:
                kho_e_grp, kho_e_urg, kho_e_lbl = "VNVLFPOG0221", "N", "MGTL"
            elif act == a5:
                kho_e_grp, kho_e_urg, kho_e_lbl = "VNVLFPOG0222", "N", "GD"

        dropped_data = []
        for item in source.selectedItems():
            taken_item = source.takeItem(source.row(item))
            if taken_item:
                data = taken_item.data(Qt.UserRole)
                if isinstance(data, dict):
                    data["block"] = self.zone_id

                    if self.zone_id == "KHO_E":
                        data["kho_e_group"], data["urgent"], data["kho_e_label"] = kho_e_grp, kho_e_urg, kho_e_lbl
                    elif self.zone_id in FLOW_ZONES:
                        pass
                    elif self.zone_id == "":
                        data["urgent"] = "N"

                    prefix = ""
                    if self.zone_id == "KHO_E":
                        prefix = f"[{data.get('kho_e_label', 'PT-N')}] "
                    elif self.zone_id != "":
                        urg = data.get("urgent", "N")
                        if urg == "Y":
                            prefix = "🔥 "
                        elif urg == "A":
                            prefix = "🅰️ "
                        elif urg == "S":
                            prefix = "🪼 "
                        elif urg == "V":
                            prefix = "🚀 "
                        elif urg == "Q":
                            prefix = "🚀 "
                        elif urg == "F":
                            prefix = "⏰ "

                    taken_item.setText(f'{prefix}{data.get("name", "N/A")} - {data.get("wms_id", "")}')
                    taken_item.setForeground(QColor(data.get("color", "#1E293B")))
                    taken_item.setData(Qt.UserRole, data)

                    self.insertItem(row, taken_item)
                    row += 1
                    dropped_data.append(data)

        event.accept()
        if dropped_data:
            self.items_dropped_signal.emit(self.zone_id, dropped_data)


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.scale = get_scale_factor()
        self.setWindowTitle("Đa Vũ Trụ Tâm Linh - Xuyên Á Đại Đạo")
        self.setStyleSheet(get_dynamic_qss(self.scale))

        self.active_threads = []
        self.picker_data = {}

        self.task_counts = {}
        self.dynamic_task_counts = {}
        self.flow_task_counts = {}
        self.flow_ssaq_counts = {}
        self.flow_5am_counts = {}
        self.kho_e_task_counts = {}

        self.badges = {}

        # Cấu hình chạy ngầm
        self.config_data = {
            "DayShift": True
        }

        self.store = LocalStore()
        self.jar = CookieJar()
        self.init_ui()
        self.setWindowState(Qt.WindowMaximized)
        self.lbl_status.setText("Đang kiểm tra cookie...")
        QTimer.singleShot(0, self.start_initialization)

    def start_thread(self, thread_obj):
        self.active_threads.append(thread_obj)
        if isinstance(thread_obj, WMSUpdateRuleThread):
            thread_obj.synced.connect(self.on_wms_synced)
        thread_obj.finished.connect(lambda: self.cleanup_thread(thread_obj))
        thread_obj.start()

    def cleanup_thread(self, thread_obj):
        if thread_obj in self.active_threads:
            self.active_threads.remove(thread_obj)

    def get_current_config(self):
        self.config_data["DayShift"] = self.btn_shift_toggle.isChecked()
        return self.config_data

    def init_ui(self):
        central_widget = QWidget()
        self.setCentralWidget(central_widget)
        main_layout = QVBoxLayout(central_widget)

        pad_main = max(6, int(12 * self.scale))
        main_layout.setContentsMargins(pad_main, pad_main, pad_main, pad_main)
        main_layout.setSpacing(pad_main)

        header_widget = QWidget()
        header_widget.setSizePolicy(QSizePolicy.Preferred, QSizePolicy.Maximum)
        header_layout = QHBoxLayout(header_widget)
        header_layout.setContentsMargins(0, 0, 0, 0)
        header_layout.setSpacing(int(8 * self.scale))

        scan_frame = QFrame()
        scan_frame.setStyleSheet("QFrame { background-color: #F5F5F5; border: 1px solid #E2E8F0; border-radius: 8px; }")
        scan_box_layout = QHBoxLayout(scan_frame)
        scan_box_layout.setContentsMargins(pad_main, pad_main, pad_main, pad_main)

        input_vbox = QVBoxLayout()
        input_vbox.setSpacing(int(6 * self.scale))

        title_search_layout = QHBoxLayout()
        lbl_scan_title = QLabel("Quỷ Môn Quan")
        lbl_scan_title.setStyleSheet(
            f"font-weight: 600; font-size: {max(11, int(14 * self.scale))}px; color: #475569; border: none;")

        self.txt_search = QLineEdit()
        self.txt_search.setPlaceholderText("🔍 Gọi Vong...")
        self.txt_search.setMinimumWidth(int(220 * self.scale))
        self.txt_search.textChanged.connect(self.on_search_text_changed)

        self.lbl_search_count = QLabel("")
        self.lbl_search_count.setStyleSheet(
            f"color: #64748B; font-weight: 600; font-size: {max(10, int(12 * self.scale))}px; margin-left: 6px;")

        title_search_layout.addWidget(lbl_scan_title)
        title_search_layout.addStretch()
        title_search_layout.addWidget(self.txt_search)
        title_search_layout.addWidget(self.lbl_search_count)

        input_vbox.addLayout(title_search_layout)

        shortcut_search = QShortcut(QKeySequence("Ctrl+F"), self)
        shortcut_search.activated.connect(self.txt_search.selectAll)
        shortcut_search.activated.connect(self.txt_search.setFocus)

        shortcut_esc = QShortcut(QKeySequence("Esc"), self.txt_search)
        shortcut_esc.activated.connect(self.txt_search.clear)
        shortcut_esc.activated.connect(self.txt_search.clearFocus)

        self.txt_scan = ScanTextEdit()
        self.txt_scan.setPlaceholderText("Paste ID và Enter...")
        self.txt_scan.setMaximumHeight(int(40 * self.scale))
        self.txt_scan.enter_pressed.connect(self.on_scan_triggered)
        input_vbox.addWidget(self.txt_scan)

        status_layout = QHBoxLayout()
        self.lbl_status = QLabel("Đang tải tài nguyên hệ thống...")
        self.lbl_status.setStyleSheet(
            f"font-weight: 500; color: #64748B; border: none; font-size: {max(10, int(12 * self.scale))}px;")
        self.progress_bar = QProgressBar()
        self.progress_bar.setRange(0, 0)
        status_layout.addWidget(self.lbl_status, stretch=8)
        status_layout.addWidget(self.progress_bar, stretch=2)
        input_vbox.addLayout(status_layout)

        scan_box_layout.addLayout(input_vbox, stretch=8)

        btn_vbox = QVBoxLayout()
        btn_vbox.setSpacing(int(6 * self.scale))
        btn_vbox.setAlignment(Qt.AlignBottom)

        btn_refresh = QPushButton("🔄 Luân Hồi")
        btn_refresh.clicked.connect(self.refresh_all_data)

        self.btn_delete = QPushButton("❌ Đầu Thai")
        self.btn_delete.setObjectName("btn_delete")
        self.btn_delete.clicked.connect(self.delete_selected_items)

        self.btn_shift_toggle = QPushButton("☀️ Ca Ngày")
        self.btn_shift_toggle.setCheckable(True)
        self.btn_shift_toggle.setChecked(True)
        self.btn_shift_toggle.setStyleSheet(
            "background-color: #10B981; color: white; border-radius: 6px; padding: 6px; font-weight: bold;")
        self.btn_shift_toggle.clicked.connect(self.on_shift_toggle_changed)

        btn_login = QPushButton("🔑 Cookie")
        btn_login.clicked.connect(self.open_login)

        btn_vbox.addWidget(btn_login)
        btn_vbox.addWidget(btn_refresh)
        btn_vbox.addWidget(self.btn_delete)
        btn_vbox.addWidget(self.btn_shift_toggle)
        scan_box_layout.addLayout(btn_vbox, stretch=2)

        header_layout.addWidget(scan_frame)
        main_layout.addWidget(header_widget)

        self.listboxes = {}
        workspace_layout = QHBoxLayout()
        workspace_layout.setSpacing(pad_main)

        left_panel_container = QWidget()
        left_layout = QVBoxLayout(left_panel_container)
        left_layout.setContentsMargins(0, 0, 0, 0)
        self.create_zone_box(left_layout, "Cõi Tạm", "#64748B", 0, 0, is_grid=False, show_badge=False,
                             is_left_panel=True, watermark_text="<3")
        workspace_layout.addWidget(left_panel_container, stretch=1)

        right_panel = QWidget()
        right_layout = QVBoxLayout(right_panel)
        right_layout.setContentsMargins(0, 0, 0, 0)
        right_layout.setSpacing(pad_main)

        tab_layout = QHBoxLayout()
        tab_layout.setSpacing(int(8 * self.scale))

        self.btn_tab_normal = QPushButton("🎯 PICK NORMAL")
        self.btn_tab_normal.setObjectName("tab_active")
        self.btn_tab_flow = QPushButton("🌊 FLOW PICK")
        self.btn_tab_flow.setObjectName("tab_inactive")

        self.btn_tab_normal.clicked.connect(lambda: self.switch_tab(0))
        self.btn_tab_flow.clicked.connect(lambda: self.switch_tab(1))

        tab_layout.addWidget(self.btn_tab_normal)
        tab_layout.addWidget(self.btn_tab_flow)
        tab_layout.addStretch()

        right_layout.addLayout(tab_layout)
        self.stacked_widget = QStackedWidget()

        # =================================================================
        # TAB 1: Normal Pick Tab
        # =================================================================
        normal_container = QWidget()
        normal_layout_main = QVBoxLayout(normal_container)
        normal_layout_main.setContentsMargins(0, 0, 0, 0)

        normal_grid = QGridLayout()
        normal_grid.setSpacing(int(6 * self.scale))

        # Hàng 0: A, A1-2, A3-4, B, B2
        self.create_zone_box(normal_grid, "Block A", "#10B981", 0, 0, True, watermark_text="A")
        self.create_zone_box(normal_grid, "Block A 1-2", "#059669", 0, 1, True, watermark_text="A1-2")
        self.create_zone_box(normal_grid, "Block A 3-4", "#047857", 0, 2, True, watermark_text="A3-4")
        self.create_zone_box(normal_grid, "Block B", "#F59E0B", 0, 3, True, watermark_text="B")
        self.create_zone_box(normal_grid, "Block B2", "#D97706", 0, 4, True, watermark_text="B2")

        # Hàng 1: B4, B1+B3+DG+FD, A&B, E, A&B&C&E
        self.create_zone_box(normal_grid, "Block B4", "#B45309", 1, 0, True, watermark_text="B4")
        self.create_zone_box(normal_grid, "Block B13DF", "#8B5CF6", 1, 1, True, watermark_text="B1+B3+DG+FD")
        self.create_zone_box(normal_grid, "Block A&B", "#3B82F6", 1, 2, True, watermark_text="AB")
        self.create_zone_box(normal_grid, "Block E", "#EC4899", 1, 3, True, watermark_text="E")
        self.create_zone_box(normal_grid, "Block A&B&C&E", "#9333EA", 1, 4, True, watermark_text="ABCE")

        # Chia đều 2 hàng, 5 cột
        normal_grid.setRowStretch(0, 1)
        normal_grid.setRowStretch(1, 1)
        for c in range(5):
            normal_grid.setColumnStretch(c, 1)

        normal_layout_main.addLayout(normal_grid)
        self.stacked_widget.addWidget(normal_container)

        # =================================================================
        # TAB 2: Flow Pick Tab
        # =================================================================
        flow_container = QWidget()
        flow_layout_main = QVBoxLayout(flow_container)
        flow_layout_main.setContentsMargins(0, 0, 0, 0)

        flow_grid = QGridLayout()
        flow_grid.setSpacing(int(6 * self.scale))

        flow_color_a = "#06B6D4"
        flow_color_b = "#F97316"
        flow_color_d = "#10B981"
        flow_color_e = "#EC4899"

        # Hàng 0: 8 ô, mỗi ô rộng 7 cột (tổng 56)
        self.create_zone_box(flow_grid, "A1", flow_color_a, 0, 0, True, colspan=7, watermark_text="A1")
        self.create_zone_box(flow_grid, "A2", flow_color_a, 0, 7, True, colspan=7, watermark_text="A2")
        self.create_zone_box(flow_grid, "A3", flow_color_a, 0, 14, True, colspan=7, watermark_text="A3")
        self.create_zone_box(flow_grid, "A4", flow_color_a, 0, 21, True, colspan=7, watermark_text="A4")
        self.create_zone_box(flow_grid, "B1", flow_color_b, 0, 28, True, colspan=7, watermark_text="B1")
        self.create_zone_box(flow_grid, "B2", flow_color_b, 0, 35, True, colspan=7, watermark_text="B2")
        self.create_zone_box(flow_grid, "B3", flow_color_b, 0, 42, True, colspan=7, watermark_text="B3")
        self.create_zone_box(flow_grid, "B4", flow_color_b, 0, 49, True, colspan=7, watermark_text="B4")

        # Hàng 1: 7 ô, mỗi ô rộng 8 cột (tổng 56)
        self.create_zone_box(flow_grid, "HV_DG", flow_color_b, 1, 0, True, colspan=8, watermark_text="HV + DG")
        self.create_zone_box(flow_grid, "FD", flow_color_b, 1, 8, True, colspan=8, watermark_text="FD")
        self.create_zone_box(flow_grid, "KHO_E", flow_color_d, 1, 16, True, colspan=8, watermark_text="KHO E")
        self.create_zone_box(flow_grid, "EF", flow_color_e, 1, 24, True, colspan=8, watermark_text="EF")
        self.create_zone_box(flow_grid, "ES123", flow_color_e, 1, 32, True, colspan=8, watermark_text="ES1 + ES2 + ES3")
        self.create_zone_box(flow_grid, "STE", flow_color_e, 1, 40, True, colspan=8, watermark_text="STE")
        self.create_zone_box(flow_grid, "SPP_PP", flow_color_b, 1, 48, True, colspan=8, watermark_text="SPP + PP")

        # Chia đều 2 hàng, 56 cột
        flow_grid.setRowStretch(0, 1)
        flow_grid.setRowStretch(1, 1)
        for c in range(56):
            flow_grid.setColumnStretch(c, 1)

        flow_layout_main.addLayout(flow_grid)
        self.stacked_widget.addWidget(flow_container)

        right_layout.addWidget(self.stacked_widget, stretch=1)
        workspace_layout.addWidget(right_panel, stretch=7)

        main_layout.addLayout(workspace_layout)

    def on_shift_toggle_changed(self):
        is_day = self.btn_shift_toggle.isChecked()
        if is_day:
            self.btn_shift_toggle.setText("☀️ Ca Ngày")
            self.btn_shift_toggle.setStyleSheet(
                "background-color: #10B981; color: white; border-radius: 6px; padding: 6px; font-weight: bold;")
        else:
            self.btn_shift_toggle.setText("🌙 Ca Đêm")
            self.btn_shift_toggle.setStyleSheet(
                "background-color: #EF4444; color: white; border-radius: 6px; padding: 6px; font-weight: bold;")

        config_data = self.get_current_config()
        self.store.update("PUT_CONFIG", data=config_data)

        self.refresh_wms_tasks()

        block_users = {}
        for uid, data in self.picker_data.items():
            block = data.get("block", "")
            if block not in block_users:
                block_users[block] = []
            block_users[block].append(data)

        for block, users in block_users.items():
            wms_thread = WMSUpdateRuleThread(block, users, self.get_current_config(), self.wms_cookie)
            self.start_thread(wms_thread)

    def on_search_text_changed(self, text):
        search_term = remove_accents(text.strip().lower())
        match_count = 0

        for lw in self.listboxes.values():
            for i in range(lw.count()):
                item = lw.item(i)
                data = item.data(Qt.UserRole)
                if not isinstance(data, dict):
                    continue

                name_raw = data.get("name", "")
                wms_id = str(data.get("wms_id", ""))
                user_id = str(data.get("user_id", ""))

                name_search = remove_accents(name_raw.lower())
                wms_id_search = wms_id.lower()
                user_id_search = user_id.lower()

                block = data.get("block", "")

                prefix = ""
                if block == "KHO_E":
                    prefix = f"[{data.get('kho_e_label', 'PT-N')}] "
                elif block != "":
                    urg = data.get("urgent", "N")
                    if urg == "Y":
                        prefix = "🔥 "
                    elif urg == "A":
                        prefix = "🅰️ "
                    elif urg == "S":
                        prefix = "🪼 "
                    elif urg == "V":
                        prefix = "🚀 "
                    elif urg == "Q":
                        prefix = "🚀 "
                    elif urg == "F":
                        prefix = "⏰ "

                base_text = f'{prefix}{name_raw} - {wms_id}'

                if search_term and (
                        search_term in name_search or search_term in wms_id_search or search_term in user_id_search):
                    item.setText(f"⭐ {base_text}")
                    item.setBackground(QColor("#FEF08A"))
                    item.setForeground(QColor("#C2410C"))
                    font = item.font()
                    font.setBold(True)
                    item.setFont(font)
                    match_count += 1
                else:
                    item.setText(base_text)
                    item.setBackground(QColor("#F5F5F5"))
                    saved_color = data.get("color", "#1E293B")
                    item.setForeground(QColor(saved_color))
                    font = item.font()
                    font.setBold(False)
                    item.setFont(font)

        if search_term:
            if match_count > 0:
                self.lbl_search_count.setText(f"({match_count} kết quả)")
                self.lbl_search_count.setStyleSheet(
                    f"color: #D97706; font-weight: 600; font-size: {max(10, int(12 * self.scale))}px; margin-left: 6px;")
            else:
                self.lbl_search_count.setText("(0 kết quả)")
                self.lbl_search_count.setStyleSheet(
                    f"color: #EF4444; font-weight: 600; font-size: {max(10, int(12 * self.scale))}px; margin-left: 6px;")
        else:
            self.lbl_search_count.setText("")

    def trigger_search_update(self):
        if hasattr(self, 'txt_search'):
            self.on_search_text_changed(self.txt_search.text())

    def switch_tab(self, index):
        self.stacked_widget.setCurrentIndex(index)
        if index == 0:
            self.btn_tab_normal.setObjectName("tab_active")
            self.btn_tab_flow.setObjectName("tab_inactive")
        else:
            self.btn_tab_normal.setObjectName("tab_inactive")
            self.btn_tab_flow.setObjectName("tab_active")

        self.btn_tab_normal.style().unpolish(self.btn_tab_normal)
        self.btn_tab_normal.style().polish(self.btn_tab_normal)
        self.btn_tab_flow.style().unpolish(self.btn_tab_flow)
        self.btn_tab_flow.style().polish(self.btn_tab_flow)

    def create_zone_box(self, parent_layout, zone_id, top_border_color, row, col, is_grid=False, show_badge=True,
                        colspan=1, is_left_panel=False, watermark_text=None):
        box_frame = QFrame()
        box_frame.setObjectName("zone_box_frame")

        box_style = f"""
        #zone_box_frame {{
            border: 1px solid #E2E8F0;
            border-top: 4px solid {top_border_color};
            border-radius: 8px;
            background-color: #F5F5F5;
        }}
        """
        box_frame.setStyleSheet(box_style)

        box_layout = QVBoxLayout(box_frame)
        pad_box = max(4, int(6 * self.scale))
        box_layout.setContentsMargins(pad_box, pad_box, pad_box, pad_box)
        box_layout.setSpacing(int(4 * self.scale))

        h_layout = QHBoxLayout()
        h_layout.setContentsMargins(0, 0, 0, 0)

        lw_id = "" if is_left_panel else zone_id

        if is_left_panel:
            lbl_title = QLabel(zone_id)
            font_size_title = max(10, int(13 * self.scale))
            lbl_title.setStyleSheet(f"font-weight: 600; font-size: {font_size_title}px; color: #1E293B;")
            h_layout.addWidget(lbl_title)
            h_layout.addStretch()

        if show_badge:
            font_size_badge = max(9, int(11 * self.scale))
            badges_dict = {}

            if lw_id == "KHO_E":
                lbl_pt = QLabel("Phú Thái\n📦 0 | 🚀 0")
                lbl_pt.setStyleSheet(
                    f"background-color: #FFFFFF; color: #06B6D4; font-weight: 600; border: 1px solid #A5F3FC; border-radius: 4px; padding: 4px 6px; font-size: {font_size_badge}px;")
                lbl_tv = QLabel("Tivi\n📦 0")
                lbl_tv.setStyleSheet(
                    f"background-color: #FFFFFF; color: #F97316; font-weight: 600; border: 1px solid #FDBA74; border-radius: 4px; padding: 4px 6px; font-size: {font_size_badge}px;")
                lbl_mgtl = QLabel("MGTL\n📦 0")
                lbl_mgtl.setStyleSheet(
                    f"background-color: #FFFFFF; color: #8B5CF6; font-weight: 600; border: 1px solid #C4B5FD; border-radius: 4px; padding: 4px 6px; font-size: {font_size_badge}px;")
                lbl_gd = QLabel("Gia Dụng\n📦 0")
                lbl_gd.setStyleSheet(
                    f"background-color: #FFFFFF; color: #10B981; font-weight: 600; border: 1px solid #6EE7B7; border-radius: 4px; padding: 4px 6px; font-size: {font_size_badge}px;")

                h_layout.addWidget(lbl_pt)
                h_layout.addWidget(lbl_tv)
                h_layout.addWidget(lbl_mgtl)
                h_layout.addWidget(lbl_gd)
                h_layout.addStretch()

                badges_dict.update({"pt": lbl_pt, "tv": lbl_tv, "mgtl": lbl_mgtl, "gd": lbl_gd})

            elif lw_id in NORMAL_BLOCKS:
                lbl_normal = QLabel("Normal\n📦 Wave: 0\n⚡ Auto: 0")
                lbl_normal.setStyleSheet(
                    f"background-color: #FFFFFF; color: #3B82F6; font-weight: 600; border: 1px solid #BFDBFE; border-radius: 4px; padding: 4px 6px; font-size: {font_size_badge}px;")
                lbl_normal.setAlignment(Qt.AlignCenter)

                lbl_urgent = QLabel("Hỏa Tốc\n🅰️ AHM: 0\n🪼 SDD: 0\n🚀 NDD: 0\n📦 Mix: 0")
                lbl_urgent.setStyleSheet(
                    f"background-color: #FFFFFF; color: #EF4444; font-weight: 600; border: 1px solid #FECACA; border-radius: 4px; padding: 4px 6px; font-size: {font_size_badge}px;")
                lbl_urgent.setAlignment(Qt.AlignCenter)

                h_layout.addWidget(lbl_normal)
                h_layout.addStretch()
                h_layout.addWidget(lbl_urgent)

                badges_dict["normal"] = lbl_normal
                badges_dict["urgent"] = lbl_urgent
            elif lw_id in FLOW_ZONES:
                lbl_flow = QLabel("📦 0")
                lbl_flow.setStyleSheet(
                    f"background-color: #FFFFFF; color: #06B6D4; font-weight: 600; border: 1px solid #A5F3FC; border-radius: 4px; padding: 4px 6px; font-size: {font_size_badge}px;")
                lbl_flow.setAlignment(Qt.AlignCenter)

                lbl_ssaq = QLabel("🚀 0")
                lbl_ssaq.setStyleSheet(
                    f"background-color: #FFFFFF; color: #9333EA; font-weight: 600; border: 1px solid #D8B4FE; border-radius: 4px; padding: 4px 6px; font-size: {font_size_badge}px;")
                lbl_ssaq.setAlignment(Qt.AlignCenter)

                lbl_5am = QLabel("⏰ 0")
                lbl_5am.setStyleSheet(
                    f"background-color: #FFFFFF; color: #D97706; font-weight: 600; border: 1px solid #FCD34D; border-radius: 4px; padding: 4px 6px; font-size: {font_size_badge}px;")
                lbl_5am.setAlignment(Qt.AlignCenter)

                h_layout.addWidget(lbl_flow)
                h_layout.addWidget(lbl_ssaq)
                h_layout.addWidget(lbl_5am)
                h_layout.addStretch()
                badges_dict["flow"] = lbl_flow
                badges_dict["ssaq"] = lbl_ssaq
                badges_dict["am5"] = lbl_5am

            self.badges[lw_id] = badges_dict

        box_layout.addLayout(h_layout)

        lw = ZoneListWidget(lw_id, self.scale, watermark_text=watermark_text)
        lw.setStyleSheet("QListWidget { border: none; background-color: transparent; }")
        lw.items_dropped_signal.connect(self.on_items_dropped_to_zone)
        lw.itemDoubleClicked.connect(self.on_item_double_clicked)
        lw.setContextMenuPolicy(Qt.CustomContextMenu)
        lw.customContextMenuRequested.connect(lambda pos, lw_ref=lw: self.on_context_menu(pos, lw_ref))
        box_layout.addWidget(lw)

        if is_left_panel:
            parent_layout.addWidget(box_frame)
        elif is_grid:
            parent_layout.addWidget(box_frame, row, col, 1, colspan)
        else:
            parent_layout.addWidget(box_frame)

        self.listboxes[lw_id] = lw

    def update_all_badges(self):
        if not hasattr(self, 'badges'): return
        total_normal = 0
        total_flow = 0

        for z_id, lb in self.listboxes.items():
            people_count = lb.count()

            if z_id in NORMAL_BLOCKS:
                total_normal += people_count
            elif z_id in FLOW_ZONES:
                total_flow += people_count

            if z_id in self.badges:
                b_dict = self.badges[z_id]

                if z_id == "KHO_E":
                    counts = self.kho_e_task_counts
                    if "pt" in b_dict: b_dict["pt"].setText(
                        f"Phú Thái\n📦 {counts.get('PT_N', 0)} | 🚀 {counts.get('PT_Q', 0)}")
                    if "tv" in b_dict: b_dict["tv"].setText(f"Tivi\n📦 {counts.get('TV', 0)}")
                    if "mgtl" in b_dict: b_dict["mgtl"].setText(f"MGTL\n📦 {counts.get('MGTL', 0)}")
                    if "gd" in b_dict: b_dict["gd"].setText(f"Gia Dụng\n📦 {counts.get('GD', 0)}")
                elif z_id in NORMAL_BLOCKS:
                    task_data = self.task_counts.get(z_id, {"normal": 0, "ahm": 0, "sdd": 0, "ndd": 0, "oth": 0})
                    dyn_data = self.dynamic_task_counts.get(z_id, {"normal": 0, "ahm": 0, "sdd": 0, "ndd": 0, "oth": 0})

                    d_norm = dyn_data.get("normal", 0)
                    t_ahm = task_data.get("ahm", 0) + dyn_data.get("ahm", 0)
                    t_sdd = task_data.get("sdd", 0) + dyn_data.get("sdd", 0)
                    t_ndd = task_data.get("ndd", 0) + dyn_data.get("ndd", 0)
                    t_oth = task_data.get("oth", 0) + dyn_data.get("oth", 0)

                    b_dict["normal"].setText(f"Normal\n📦 Wave: {task_data.get('normal', 0)}\n⚡ Auto: {d_norm}")
                    b_dict["urgent"].setText(
                        f"Hỏa Tốc\n🅰️ AHM: {t_ahm}\n🪼 SDD: {t_sdd}\n🚀 NDD: {t_ndd}\n📦 Mix: {t_oth}")
                elif z_id in FLOW_ZONES:
                    f_qty = self.flow_task_counts.get(z_id, 0)
                    q_qty = self.flow_ssaq_counts.get(z_id, 0)
                    if "flow" in b_dict: b_dict["flow"].setText(f"📦 {f_qty}")
                    if "ssaq" in b_dict: b_dict["ssaq"].setText(f"🚀 {q_qty}")
                    a_qty = self.flow_5am_counts.get(z_id, 0)
                    if "am5" in b_dict: b_dict["am5"].setText(f"⏰ {a_qty}")

        if hasattr(self, 'btn_tab_normal'):
            self.btn_tab_normal.setText(f"🎯 PICK NORMAL (👤 Tổng: {total_normal})")
            self.btn_tab_flow.setText(f"🌊 FLOW PICK (👤 Tổng: {total_flow})")

    @property
    def wfm_cookie(self):
        return self.jar.header(WFM_HOST)

    @property
    def wms_cookie(self):
        return self.jar.header(WMS_HOST)

    def start_initialization(self):
        self.refresh_all_data()
        self.check_session(prompt=True)

    def check_session(self, prompt=False):
        thread = CheckSessionThread(self.wfm_cookie, self.wms_cookie)
        thread.checked.connect(lambda wfm, wms: self.on_session_checked(wfm, wms, prompt))
        self.start_thread(thread)

    def on_session_checked(self, wfm_ok, wms_ok, prompt):
        self.progress_bar.setRange(0, 100)
        self.progress_bar.setValue(100)
        mark = lambda ok: "✅" if ok else "❌"
        self.lbl_status.setText(f"Phiên đăng nhập: WFM {mark(wfm_ok)} | WMS {mark(wms_ok)}")
        self.lbl_status.setStyleSheet(f"color: {'#10B981' if wfm_ok and wms_ok else '#EF4444'};")
        if prompt and not (wfm_ok and wms_ok):
            self.open_login()

    def open_login(self):
        dialog = LoginDialog(self.jar, self)
        result = dialog.exec_()
        dialog.deleteLater()
        if result == QDialog.Accepted:
            QTimer.singleShot(500, self.after_login)

    def after_login(self):
        self.refresh_all_data()
        self.check_session()

    def on_wms_synced(self, ok, message):
        self.lbl_status.setText("✅ WMS đã nhận lệnh điều người." if ok else f"❌ WMS chưa nhận: {message}")
        self.lbl_status.setStyleSheet(f"color: {'#10B981' if ok else '#EF4444'};")

    def on_lookup_failed(self, scanned_id):
        self.lbl_status.setText(f"❌ Không lấy được thông tin {scanned_id}. Kiểm tra ID hoặc đăng nhập lại.")
        self.lbl_status.setStyleSheet("color: #EF4444;")

    def on_scan_triggered(self, text):
        self.txt_scan.clear()
        if not text.strip(): return
        self.lbl_status.setText("Đang gọi API lấy thông tin nhân sự...")
        self.lbl_status.setStyleSheet("color: #3B82F6;")
        api_thread = ProcessApiThread(text, self.wfm_cookie, self.wms_cookie)
        api_thread.lookup_failed.connect(self.on_lookup_failed)
        api_thread.result_ready.connect(self.add_item_to_ui_and_firebase)
        self.start_thread(api_thread)

    @pyqtSlot(object)
    def add_item_to_ui_and_firebase(self, data):
        uid = data.get("user_id", "")
        if not uid: return

        if uid in self.picker_data:
            data["block"] = self.picker_data[uid].get("block", "")
            data["urgent"] = self.picker_data[uid].get("urgent", "N")
            if "kho_e_group" in self.picker_data[uid]:
                data["kho_e_group"] = self.picker_data[uid].get("kho_e_group")
                data["kho_e_label"] = self.picker_data[uid].get("kho_e_label")

        self.picker_data[uid] = data

        for lb in self.listboxes.values():
            for i in range(lb.count()):
                existing_item = lb.item(i)
                if existing_item and isinstance(existing_item.data(Qt.UserRole), dict) and existing_item.data(
                        Qt.UserRole).get("user_id") == uid:
                    lb.takeItem(i)
                    break

        block_name = str(data.get("block", "")).strip()
        fallback_lb = self.listboxes.get("", list(self.listboxes.values())[0])
        target_lb = self.listboxes.get(block_name, fallback_lb)

        item = QListWidgetItem("")

        prefix = ""
        if block_name == "KHO_E":
            prefix = f"[{data.get('kho_e_label', 'PT-N')}] "
        elif block_name != "":
            urg = data.get("urgent", "N")
            if urg == "Y":
                prefix = "🔥 "
            elif urg == "A":
                prefix = "🅰️ "
            elif urg == "S":
                prefix = "🪼 "
            elif urg == "V":
                prefix = "🚀 "
            elif urg == "Q":
                prefix = "🚀 "
            elif urg == "F":
                prefix = "⏰ "

        item.setText(f'{prefix}{data.get("name", "N/A")} - {data.get("wms_id", "")}')
        item.setForeground(QColor(data.get("color", "#1E293B")))
        item.setData(Qt.UserRole, data)
        item.setFlags(item.flags() | Qt.ItemIsSelectable | Qt.ItemIsDragEnabled | Qt.ItemIsEnabled)

        target_lb.addItem(item)
        target_lb.scrollToBottom()

        self.store.update("PUT", data=data)
        self.lbl_status.setText(f"✅ Đã thêm {data['name']}")
        self.lbl_status.setStyleSheet("color: #10B981;")
        self.update_all_badges()
        self.trigger_search_update()

    @pyqtSlot(str, list)
    def on_items_dropped_to_zone(self, zone_id, dropped_data):
        for data in dropped_data:
            self.picker_data[data["user_id"]] = data
            self.store.update("PUT", data=data)

        wms_thread = WMSUpdateRuleThread(zone_id, dropped_data, self.get_current_config(), self.wms_cookie)
        self.start_thread(wms_thread)
        self.update_all_badges()
        self.trigger_search_update()

    @pyqtSlot(QListWidgetItem)
    def on_item_double_clicked(self, item):
        data = item.data(Qt.UserRole)
        if not isinstance(data, dict): return

        if not data.get("block"): return

        if data.get("block") == "KHO_E":
            self.on_context_menu(self.listboxes["KHO_E"].mapFromGlobal(QCursor.pos()), self.listboxes["KHO_E"])
            return

        urgent_state = data.get("urgent", "N")

        if data.get("block") in FLOW_ZONES:
            if urgent_state == "N":
                data["urgent"] = "Q"
            else:
                data["urgent"] = "N"
        else:
            if urgent_state == "N":
                data["urgent"] = "Y"
            elif urgent_state == "Y":
                data["urgent"] = "A"
            elif urgent_state == "A":
                data["urgent"] = "S"
            elif urgent_state == "S":
                data["urgent"] = "V"
            else:
                data["urgent"] = "N"

        prefix = ""
        if data.get("block") != "":
            urg = data.get("urgent", "N")
            if urg == "Y":
                prefix = "🔥 "
            elif urg == "A":
                prefix = "🅰️ "
            elif urg == "S":
                prefix = "🪼 "
            elif urg == "V":
                prefix = "🚀 "
            elif urg == "Q":
                prefix = "🚀 "
            elif urg == "F":
                prefix = "⏰ "
        item.setText(f'{prefix}{data.get("name", "N/A")} - {data.get("wms_id", "")}')
        item.setData(Qt.UserRole, data)

        self.picker_data[data["user_id"]] = data
        self.store.update("PUT", data=data)

        wms_thread = WMSUpdateRuleThread(data.get("block"), [data], self.get_current_config(), self.wms_cookie)
        self.start_thread(wms_thread)
        self.trigger_search_update()

    def on_context_menu(self, pos, list_widget):
        item = list_widget.itemAt(pos)
        if not item: return
        data = item.data(Qt.UserRole)
        menu = QMenu(self)

        act_y = act_a = act_s = act_v = act_n = act_q = act_f = None
        actions_kho_e = {}

        if not data.get("block"):
            pass
        elif data.get("block") == "KHO_E":
            actions_kho_e["PT_N"] = menu.addAction("📦 Gán Phú Thái Normal")
            actions_kho_e["PT_Q"] = menu.addAction("🚀 Gán IntraNDD")
            actions_kho_e["TV"] = menu.addAction("📦 Gán Tivi")
            actions_kho_e["MGTL"] = menu.addAction("📦 Gán MGTL")
            actions_kho_e["GD"] = menu.addAction("📦 Gán Gia Dụng")
            menu.addSeparator()
        elif data.get("block") in FLOW_ZONES:
            act_n = menu.addAction("📦 Gán Flow Thường")
            act_q = menu.addAction("🚀 Gán Flow IntraNDD")
            act_f = menu.addAction("⏰ Gán Flow 5AM")
            menu.addSeparator()
        elif data.get("block") not in FLOW_ZONES:
            act_n = menu.addAction("👤 Gán Đơn Bình Thường")
            menu.addSeparator()
            act_y = menu.addAction("🔥 Gán Tất Cả Express")
            act_a = menu.addAction("🅰️ Gán Tất Cả AHM")
            act_s = menu.addAction("🪼 Gán SDD")
            act_v = menu.addAction("🚀 Gán NDD (50057)")

        menu.addSeparator()
        act_del = menu.addAction("❌ Xóa nhân sự")

        action = menu.exec_(list_widget.mapToGlobal(pos))
        if not action: return

        if action == act_del:
            self.store.update("DELETE", user_id=data["user_id"])
            list_widget.takeItem(list_widget.row(item))
            self.update_all_badges()

            data_to_reset = data.copy()
            data_to_reset["urgent"] = "N"
            wms_thread = WMSUpdateRuleThread("", [data_to_reset], self.get_current_config(), self.wms_cookie)
            self.start_thread(wms_thread)
            self.trigger_search_update()

        elif data.get("block") == "KHO_E" and action in actions_kho_e.values():
            if action == actions_kho_e["PT_N"]:
                data["kho_e_group"], data["urgent"], data["kho_e_label"] = "VNVLFPOG0211", "N", "PT-N"
            elif action == actions_kho_e["PT_Q"]:
                data["kho_e_group"], data["urgent"], data["kho_e_label"] = "VNVLFPOG0219", "Q", "PT-Q"
            elif action == actions_kho_e["TV"]:
                data["kho_e_group"], data["urgent"], data["kho_e_label"] = "VNVLFPOG0220", "N", "TV"
            elif action == actions_kho_e["MGTL"]:
                data["kho_e_group"], data["urgent"], data["kho_e_label"] = "VNVLFPOG0221", "N", "MGTL"
            elif action == actions_kho_e["GD"]:
                data["kho_e_group"], data["urgent"], data["kho_e_label"] = "VNVLFPOG0222", "N", "GD"

            item.setText(f'[{data["kho_e_label"]}] {data.get("name", "N/A")} - {data.get("wms_id", "")}')
            item.setData(Qt.UserRole, data)

            self.picker_data[data["user_id"]] = data
            self.store.update("PUT", data=data)
            wms_thread = WMSUpdateRuleThread(data.get("block"), [data], self.get_current_config(), self.wms_cookie)
            self.start_thread(wms_thread)
            self.trigger_search_update()

        elif act_y and action == act_y:
            data["urgent"] = "Y"
            item.setText(f'🔥 {data.get("name", "N/A")} - {data.get("wms_id", "")}')
            item.setData(Qt.UserRole, data)
            self.store.update("PUT", data=data)
            wms_thread = WMSUpdateRuleThread(data.get("block"), [data], self.get_current_config(), self.wms_cookie)
            self.start_thread(wms_thread)
            self.trigger_search_update()

        elif act_a and action == act_a:
            data["urgent"] = "A"
            item.setText(f'🅰️ {data.get("name", "N/A")} - {data.get("wms_id", "")}')
            item.setData(Qt.UserRole, data)
            self.store.update("PUT", data=data)
            wms_thread = WMSUpdateRuleThread(data.get("block"), [data], self.get_current_config(), self.wms_cookie)
            self.start_thread(wms_thread)
            self.trigger_search_update()

        elif act_s and action == act_s:
            data["urgent"] = "S"
            item.setText(f'🪼 {data.get("name", "N/A")} - {data.get("wms_id", "")}')
            item.setData(Qt.UserRole, data)
            self.store.update("PUT", data=data)
            wms_thread = WMSUpdateRuleThread(data.get("block"), [data], self.get_current_config(), self.wms_cookie)
            self.start_thread(wms_thread)
            self.trigger_search_update()

        elif act_v and action == act_v:
            data["urgent"] = "V"
            item.setText(f'🚀 {data.get("name", "N/A")} - {data.get("wms_id", "")}')
            item.setData(Qt.UserRole, data)
            self.store.update("PUT", data=data)
            wms_thread = WMSUpdateRuleThread(data.get("block"), [data], self.get_current_config(), self.wms_cookie)
            self.start_thread(wms_thread)
            self.trigger_search_update()

        elif act_f and action == act_f:
            data["urgent"] = "F"
            item.setText(f'⏰ {data.get("name", "N/A")} - {data.get("wms_id", "")}')
            item.setData(Qt.UserRole, data)
            self.picker_data[data["user_id"]] = data
            self.store.update("PUT", data=data)
            wms_thread = WMSUpdateRuleThread(data.get("block"), [data], self.get_current_config(), self.wms_cookie)
            self.start_thread(wms_thread)
            self.trigger_search_update()

        elif act_q and action == act_q:
            data["urgent"] = "Q"
            item.setText(f'🚀 {data.get("name", "N/A")} - {data.get("wms_id", "")}')
            item.setData(Qt.UserRole, data)
            self.store.update("PUT", data=data)
            wms_thread = WMSUpdateRuleThread(data.get("block"), [data], self.get_current_config(), self.wms_cookie)
            self.start_thread(wms_thread)
            self.trigger_search_update()

        elif act_n and action == act_n:
            data["urgent"] = "N"
            item.setText(f'{data.get("name", "N/A")} - {data.get("wms_id", "")}')
            item.setData(Qt.UserRole, data)
            self.store.update("PUT", data=data)
            wms_thread = WMSUpdateRuleThread(data.get("block"), [data], self.get_current_config(), self.wms_cookie)
            self.start_thread(wms_thread)
            self.trigger_search_update()

    def delete_selected_items(self):
        deleted_pickers = []
        for lb in self.listboxes.values():
            for item in list(lb.selectedItems()):
                data = item.data(Qt.UserRole)
                deleted_pickers.append(data)
                self.store.update("DELETE", user_id=data["user_id"])
                lb.takeItem(lb.row(item))

        self.update_all_badges()

        if deleted_pickers:
            for p in deleted_pickers: p["urgent"] = "N"
            wms_thread = WMSUpdateRuleThread("", deleted_pickers, self.get_current_config(), self.wms_cookie)
            self.start_thread(wms_thread)
        self.trigger_search_update()

    def refresh_all_data(self):
        try:
            db = self.store.load()
        except Exception as e:
            print(f"[DEBUG][LocalStore] {e}")
            self.on_data_loaded(None, None)
            return
        self.on_data_loaded(db["pickers"], db["config"])

    def refresh_wms_tasks(self):
        self.lbl_status.setText("🔄 Đang lấy danh sách Tasks WMS...")

        task_thread = FetchTasksThread(self.wms_cookie, self.get_current_config())
        task_thread.tasks_fetched.connect(self.on_wms_tasks_fetched)
        self.start_thread(task_thread)

        dynamic_thread = FetchDynamicTasksThread(self.wms_cookie, self.get_current_config())
        dynamic_thread.tasks_fetched.connect(self.on_dynamic_tasks_fetched)
        self.start_thread(dynamic_thread)

        flow_thread = FetchFlowTasksThread(self.wms_cookie, self.get_current_config())
        flow_thread.tasks_fetched.connect(self.on_flow_tasks_fetched)
        self.start_thread(flow_thread)

    @pyqtSlot(dict)
    def on_wms_tasks_fetched(self, counts):
        self.task_counts = counts
        self.update_all_badges()
        self.lbl_status.setText("✅ Đã làm mới số liệu Task WMS.")
        self.lbl_status.setStyleSheet("color: #10B981;")

    @pyqtSlot(dict)
    def on_dynamic_tasks_fetched(self, counts):
        self.dynamic_task_counts = counts
        self.update_all_badges()

    @pyqtSlot(dict)
    def on_flow_tasks_fetched(self, counts):
        self.flow_task_counts = counts.get("normal", {})
        self.flow_ssaq_counts = counts.get("ssaq", {})
        self.flow_5am_counts = counts.get("am5", {})
        self.kho_e_task_counts = counts.get("kho_e", {})
        self.update_all_badges()

    def on_data_loaded(self, pickers_dict, config_dict):
        self.progress_bar.setRange(0, 100)
        self.progress_bar.setValue(100)

        def _parse_bool(val):
            if isinstance(val, bool): return val
            if isinstance(val, str): return val.lower() == 'true'
            return bool(val)

        if config_dict is not None and isinstance(config_dict, dict):
            self.config_data.update(config_dict)

            is_day_shift = _parse_bool(config_dict.get("DayShift", True))
            self.config_data["DayShift"] = is_day_shift
            self.btn_shift_toggle.blockSignals(True)
            self.btn_shift_toggle.setChecked(is_day_shift)
            if is_day_shift:
                self.btn_shift_toggle.setText("☀️ Ca Ngày")
                self.btn_shift_toggle.setStyleSheet(
                    "background-color: #10B981; color: white; border-radius: 6px; padding: 6px; font-weight: bold;")
            else:
                self.btn_shift_toggle.setText("🌙 Ca Đêm")
                self.btn_shift_toggle.setStyleSheet(
                    "background-color: #EF4444; color: white; border-radius: 6px; padding: 6px; font-weight: bold;")
            self.btn_shift_toggle.blockSignals(False)

        if pickers_dict is None:
            self.lbl_status.setText("❌ Không đọc được picker_data.json!")
            self.lbl_status.setStyleSheet("color: #EF4444;")
            self.refresh_wms_tasks()
            return

        for lb in self.listboxes.values(): lb.clear()
        self.picker_data = {}

        if not pickers_dict:
            self.update_all_badges()
            self.refresh_wms_tasks()
            return

        if isinstance(pickers_dict, list):
            pickers_dict = {str(i): v for i, v in enumerate(pickers_dict) if v is not None}

        for k, v in pickers_dict.items():
            if isinstance(v, dict):
                v["user_id"] = str(k)
                self.picker_data[str(k)] = v

            block_name = str(v.get("block", "")).strip()
            fallback_lb = self.listboxes.get("", list(self.listboxes.values())[0])
            target_lb = self.listboxes.get(block_name, fallback_lb)

            item = QListWidgetItem("")

            prefix = ""
            if block_name == "KHO_E":
                prefix = f"[{v.get('kho_e_label', 'PT-N')}] "
            elif block_name != "":
                urg = v.get("urgent", "N")
                if urg == "Y":
                    prefix = "🔥 "
                elif urg == "A":
                    prefix = "🅰️ "
                elif urg == "S":
                    prefix = "🪼 "
                elif urg == "V":
                    prefix = "🚀 "
                elif urg == "Q":
                    prefix = "🚀 "
                elif urg == "F":
                    prefix = "⏰ "

            item.setText(f'{prefix}{v.get("name", "N/A")} - {v.get("wms_id", "")}')
            item.setForeground(QColor(v.get("color", "#1E293B")))
            item.setFlags(item.flags() | Qt.ItemIsSelectable | Qt.ItemIsDragEnabled | Qt.ItemIsEnabled)
            item.setData(Qt.UserRole, v)

            target_lb.addItem(item)

        self.update_all_badges()
        self.lbl_status.setText("✅ Đã tải dữ liệu.")
        self.lbl_status.setStyleSheet("color:  #10B981;")
        self.refresh_wms_tasks()
        self.trigger_search_update()


if __name__ == "__main__":
    QApplication.setAttribute(Qt.AA_EnableHighDpiScaling, True)
    QApplication.setAttribute(Qt.AA_UseHighDpiPixmaps, True)

    app = QApplication(sys.argv)
    window = MainWindow()
    window.show()
    sys.exit(app.exec_())