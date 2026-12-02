extends Control
## Boot loader & tactical Season 1 launcher for Last Survivor (Godot 4.3 Mobile/Android).

@onready var status_label: Label = $CenterBox/Panel/VBox/StatusLabel
@onready var progress_bar: ProgressBar = $CenterBox/Panel/VBox/ProgressBar
@onready var lobby_box: VBoxContainer = $CenterBox/Panel/VBox/LobbyBox
@onready var info_label: Label = $CenterBox/Panel/VBox/LobbyBox/InfoLabel
@onready var start_button: Button = $CenterBox/Panel/VBox/LobbyBox/StartButton

var _boot_elapsed: float = 0.0
var _boot_done: bool = false

func _ready() -> void:
	if lobby_box:
		lobby_box.visible = false
	if status_label:
		status_label.text = "Initializing Device Optimizer & Season 1 Assets..."
	if progress_bar:
		progress_bar.value = 15.0

	var optimizer := get_node_or_null("/root/DeviceOptimizer")
	if optimizer and optimizer.has_method("detect_device_capabilities"):
		var caps: Dictionary = optimizer.call("detect_device_capabilities")
		if info_label:
			info_label.text = "Device Tier: %s | RAM: %s MB | Mode: %s" % [
				str(caps.get("tier", "low")).to_upper(),
				str(caps.get("ram_mb", 2048)),
				GameManager.get_queue_key()
			]

	var fb := get_node_or_null("/root/FirebaseClient")
	if fb and fb.has_method("sign_in_guest"):
		fb.call("sign_in_guest")

	var mp := get_node_or_null("/root/MultiplayerManager")
	if mp and mp.has_method("connect_to_server"):
		mp.call("connect_to_server")

	if start_button:
		start_button.pressed.connect(_on_start_pressed)

func _process(delta: float) -> void:
	if _boot_done:
		return
	_boot_elapsed += delta
	var pct := clampf(15.0 + (_boot_elapsed / 1.2) * 85.0, 15.0, 100.0)
	if progress_bar:
		progress_bar.value = pct
	if _boot_elapsed >= 1.2:
		_boot_done = true
		GameManager.set_state("lobby")
		if status_label:
			status_label.text = "Season 1: Sakura & Bermuda Ready"
		if lobby_box:
			lobby_box.visible = true

func _on_start_pressed() -> void:
	GameManager.set_state("matchmaking")
	if status_label:
		status_label.text = "Connecting to Matchmaking Queue (%s)..." % GameManager.get_queue_key()
	var mp := get_node_or_null("/root/MultiplayerManager")
	if mp and mp.has_method("find_match"):
		mp.call("find_match", "Classic", "Squad")
