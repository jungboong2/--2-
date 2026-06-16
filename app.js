/* ==========================================================================
   BioPosture AI - Core Logic & AI Engine
   ========================================================================== */

// Global state variables
let holistic = null;
let camera = null;
let videoElement = null;
let canvasElement = null;
let canvasCtx = null;
let audioCtx = null;

// Session details
let sessionStartTime = null;
let sessionTimerInterval = null;

// Calibration state
let isCalibrated = false;
let calibrationFrames = [];
let isCalibrating = false;
let calibrationCountdown = 3;
let calibratedData = {
  eyeDistance: 0.08,
  shouldersMidY: 0.65,
  shoulderWidth: 0.2,
  noseToShoulderVert: 0.15,
  pitchRatio: 1.0,
  yawRatio: 1.0,
  shouldersMidX: 0.5
};

// Posture tracking states (for persistence alerts)
let postureStates = {
  turtle: { active: false, startTime: null, thresholdTime: 5000 },  // 5 seconds
  slouch: { active: false, startTime: null, thresholdTime: 5000 },
  droop: { active: false, startTime: null, thresholdTime: 5000 },
  symmetry: { active: false, startTime: null, thresholdTime: 7000 }
};

// Behavioral counters
let behaviorCounters = {
  yawn: 0,
  chin: 0,
  hair: 0,
  squirm: 0,
  wander: 0
};

// Tracking timers to prevent double triggers
let lastTriggers = {
  yawn: 0,
  chin: 0,
  hair: 0,
  squirm: 0,
  wander: 0,
  postureAlert: 0
};

// Sliding windows for motion tracking
let motionHistory = []; // stores {x, y, time} of shoulder midpoint
const MOTION_WINDOW_MS = 5000; // 5 seconds sliding window
let activeBehaviors = {
  yawn: false,
  chin: false,
  hair: false,
  wander: false,
  squirm: false
};

// Yawning detection state
let yawnFrames = 0;
const YAWN_FRAME_THRESHOLD = 25; // consecutive frames with high MAR (~1.5s)

// Focus score history
let focusScore = 100;
let focusHistory = [];
let focusLabels = [];
let focusChartInstance = null;

// stretching states
let isStretching = false;
let stretchTimer = 15;
let stretchInterval = null;
let worstPostureType = 'neck';

/* ==========================================================================
   1. Initialization & UI Setup
   ========================================================================== */

document.addEventListener('DOMContentLoaded', async () => {
  videoElement = document.getElementById('input-video');
  canvasElement = document.getElementById('output-canvas');
  canvasCtx = canvasElement.getContext('2d');

  // Adjust canvas size to match layout
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);

  // Initialize UI controls
  setupUIControls();
  
  // Initialize Chart.js
  initFocusChart();

  // Enumerate cameras and populate selector
  await enumerateCameras();
});

function resizeCanvas() {
  const rect = canvasElement.parentElement.getBoundingClientRect();
  canvasElement.width = rect.width;
  canvasElement.height = rect.width * 0.75; // 4:3 Aspect Ratio
}

function setupUIControls() {
  const btnToggleCam = document.getElementById('btn-toggle-cam');
  const btnCalibrate = document.getElementById('btn-calibrate');
  const btnStartStretch = document.getElementById('btn-start-stretch');
  const cameraSelect = document.getElementById('camera-select');
  
  btnToggleCam.addEventListener('click', toggleCamera);
  btnCalibrate.addEventListener('click', startCalibration);
  btnStartStretch.addEventListener('click', startStretchingGuide);

  // Re-open camera if device is changed while running
  cameraSelect.addEventListener('change', () => {
    if (camera) {
      toggleCamera(); // stop
      setTimeout(() => toggleCamera(), 300); // restart with new device
    }
  });

  // Biolab Tabs switcher
  const tabBtns = document.querySelectorAll('.tab-btn');
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      tabBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      
      const tabId = btn.getAttribute('data-tab');
      const contents = document.querySelectorAll('.tab-content');
      contents.forEach(c => c.classList.remove('active'));
      document.getElementById(tabId).classList.add('active');
    });
  });
}

function startSessionTimer() {
  sessionStartTime = new Date();
  const sessionTimeEl = document.getElementById('session-time');
  
  sessionTimerInterval = setInterval(() => {
    const diff = new Date() - sessionStartTime;
    const hrs = String(Math.floor(diff / 3600000)).padStart(2, '0');
    const mins = String(Math.floor((diff % 3600000) / 60000)).padStart(2, '0');
    const secs = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
    sessionTimeEl.innerText = `${hrs}:${mins}:${secs}`;
  }, 1000);
}

/* ==========================================================================
   1-B. Camera Device Enumeration
   ========================================================================== */

async function enumerateCameras() {
  const select = document.getElementById('camera-select');
  try {
    // Request permission first so labels are available
    const tempStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    tempStream.getTracks().forEach(t => t.stop());

    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoDevices = devices.filter(d => d.kind === 'videoinput');

    select.innerHTML = '';
    if (videoDevices.length === 0) {
      select.innerHTML = '<option value="">카메라를 찾을 수 없습니다</option>';
      return;
    }

    videoDevices.forEach((device, idx) => {
      const opt = document.createElement('option');
      opt.value = device.deviceId;
      opt.text = device.label || `카메라 ${idx + 1}`;
      select.appendChild(opt);
    });

    // Prefer external camera: if multiple cameras, try to pre-select non-built-in
    if (videoDevices.length > 1) {
      const external = videoDevices.find(d =>
        d.label && !/(integrated|built.?in|facetime|ir camera)/i.test(d.label)
      );
      if (external) select.value = external.deviceId;
    }
  } catch (err) {
    console.warn('카메라 열거 실패:', err);
    select.innerHTML = '<option value="">권한이 필요합니다</option>';
  }
}

/* ==========================================================================
   2. Webcam & MediaPipe Holistic Setup
   ========================================================================== */

function toggleCamera() {
  const btnToggleCam = document.getElementById('btn-toggle-cam');
  const cameraIndicator = document.getElementById('camera-indicator');
  const cameraStatusDot = document.querySelector('#camera-status .status-dot');
  const cameraStatusText = document.querySelector('#camera-status .status-text');

  if (camera) {
    // Stop camera
    camera.stop();
    camera = null;
    
    // Update UI
    btnToggleCam.innerHTML = '<i class="fa-solid fa-camera"></i> 카메라 켜기';
    btnToggleCam.classList.remove('btn-secondary');
    btnToggleCam.classList.add('btn-primary');
    cameraIndicator.innerText = 'OFFLINE';
    cameraIndicator.className = 'badge';
    
    cameraStatusDot.className = 'status-dot dot-red';
    cameraStatusText.innerText = '웹캠 연결 안 됨';
    
    document.getElementById('btn-calibrate').disabled = true;
    document.getElementById('loading-overlay').classList.remove('hidden');

    // Stop and reset session timer on camera close
    if (sessionTimerInterval) {
      clearInterval(sessionTimerInterval);
      sessionTimerInterval = null;
    }
    document.getElementById('session-time').innerText = "00:00:00";
    return;
  }

  // Start initialization of MediaPipe
  initHolisticModel();
}

function initHolisticModel() {
  const modelStatusDot = document.querySelector('#model-status .status-dot');
  const modelStatusText = document.querySelector('#model-status .status-text');
  
  modelStatusDot.className = 'status-dot dot-yellow';
  modelStatusText.innerText = 'AI 모델 로딩 중...';
  
  holistic = new Holistic({
    locateFile: (file) => {
      return `https://cdn.jsdelivr.net/npm/@mediapipe/holistic@0.5.1675471629/${file}`;
    }
  });

  holistic.setOptions({
    modelComplexity: 1,
    smoothLandmarks: true,
    enableSegmentation: false,
    refineFaceLandmarks: true,
    minDetectionConfidence: 0.5,
    minTrackingConfidence: 0.5
  });

  holistic.onResults(onHolisticResults);

  // --- Native getUserMedia (works with any connected camera) ---
  const selectedDeviceId = document.getElementById('camera-select').value;

  const constraints = {
    video: {
      deviceId: selectedDeviceId ? { exact: selectedDeviceId } : undefined,
      width:  { ideal: 1280, min: 320 },
      height: { ideal: 720,  min: 240 },
      frameRate: { ideal: 30 }
    },
    audio: false
  };

  navigator.mediaDevices.getUserMedia(constraints)
    .then(stream => {
      // Attach stream to hidden video element
      videoElement.srcObject = stream;
      videoElement.onloadedmetadata = () => {
        videoElement.play();

        // Store cleanup info on camera object (reuse existing variable)
        camera = {
          stream,
          rafId: null,
          stop() {
            cancelAnimationFrame(this.rafId);
            this.stream.getTracks().forEach(t => t.stop());
            videoElement.srcObject = null;
          }
        };

        // Drive MediaPipe from requestAnimationFrame loop
        async function processFrame() {
          if (!camera) return;
          if (videoElement.readyState >= 2) {
            await holistic.send({ image: videoElement });
          }
          camera.rafId = requestAnimationFrame(processFrame);
        }

        // Start frame loop
        camera.rafId = requestAnimationFrame(processFrame);

        // Update UI — camera is live
        const btnToggleCam = document.getElementById('btn-toggle-cam');
        const cameraIndicator = document.getElementById('camera-indicator');
        const cameraStatusDot = document.querySelector('#camera-status .status-dot');
        const cameraStatusText = document.querySelector('#camera-status .status-text');

        btnToggleCam.innerHTML = '<i class="fa-solid fa-power-off"></i> 카메라 끄기';
        btnToggleCam.classList.remove('btn-primary');
        btnToggleCam.classList.add('btn-secondary');
        cameraIndicator.innerText = 'LIVE';
        cameraIndicator.className = 'badge badge-accent';
        cameraStatusDot.className = 'status-dot dot-green';
        cameraStatusText.innerText = '웹캠 활성화됨';
        document.getElementById('btn-calibrate').disabled = false;

        // Show active track label in selector for confirmation
        const track = stream.getVideoTracks()[0];
        if (track) {
          const settings = track.getSettings();
          console.log(`[BioPosture] 카메라 연결됨: ${track.label} | ${settings.width}x${settings.height} @ ${settings.frameRate}fps`);
        }

        // Start Session Timer
        startSessionTimer();
      };
    })
    .catch(err => {
      console.error('getUserMedia 실패:', err);
      let msg = '웹캠을 시작할 수 없습니다.';
      if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError')
        msg = '선택한 카메라를 찾을 수 없습니다. 드롭다운에서 다른 카메라를 선택해 주세요.';
      else if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
        msg = '카메라 접근 권한이 차단되어 있습니다. 브라우저 주소창의 카메라 아이콘을 클릭해 권한을 허용해 주세요.';
      else if (err.name === 'OverconstrainedError')
        msg = '선택한 카메라가 요청한 해상도를 지원하지 않습니다. 자동으로 재시도합니다.';
      alert(msg);
      camera = null; // reset flag so toggleCamera returns to off state
    });
}

/* ==========================================================================
   3. Posture & Behavioral Calculation Algorithms
   ========================================================================== */

function onHolisticResults(results) {
  // Hide loading overlay on first results frame
  const loadingOverlay = document.getElementById('loading-overlay');
  if (!loadingOverlay.classList.contains('hidden')) {
    loadingOverlay.classList.add('hidden');
    
    const modelStatusDot = document.querySelector('#model-status .status-dot');
    const modelStatusText = document.querySelector('#model-status .status-text');
    modelStatusDot.className = 'status-dot dot-green';
    modelStatusText.innerText = 'AI 모델 준비 완료';
  }

  // Clear and save canvas state
  canvasCtx.save();
  canvasCtx.clearRect(0, 0, canvasElement.width, canvasElement.height);
  
  // Draw mirror-flipped image to canvas first
  canvasCtx.translate(canvasElement.width, 0);
  canvasCtx.scale(-1, 1);
  canvasCtx.drawImage(results.image, 0, 0, canvasElement.width, canvasElement.height);

  // Extract landmarks
  const pose = results.poseLandmarks;
  const face = results.faceLandmarks;
  const handL = results.leftHandLandmarks;
  const handR = results.rightHandLandmarks;

  // Draw cybernetic overlay lines
  drawCyberneticOverlay(pose, face, handL, handR);

  // If in calibration process, harvest frames
  if (isCalibrating && pose && face) {
    calibrationFrames.push({ pose, face });
    return; // Pause analysis during calibration
  }

  // If calibrated, proceed with real-time analysis
  if (isCalibrated && pose && face) {
    analyzePostureAndBehaviors(pose, face, handL, handR);
  }

  canvasCtx.restore();
}

// Draw a beautiful glowing grid of lines on the canvas
function drawCyberneticOverlay(pose, face, handL, handR) {
  // Glow properties
  canvasCtx.shadowBlur = 8;
  canvasCtx.lineWidth = 2;

  // 1. Draw Face Contours
  if (face) {
    canvasCtx.strokeStyle = 'rgba(0, 242, 254, 0.4)'; // Cyber Cyan
    canvasCtx.shadowColor = '#00f2fe';
    
    // Draw outer facial boundary and eyes
    // Using MediaPipe's drawing_utils helpers
    drawConnectors(canvasCtx, face, FACEMESH_CONTOURS, {color: 'rgba(0, 242, 254, 0.55)', lineWidth: 1.2});
  }

  // 2. Draw Pose Connections
  if (pose) {
    canvasCtx.strokeStyle = 'rgba(127, 0, 255, 0.5)'; // Cyber Purple
    canvasCtx.shadowColor = '#7f00ff';
    
    // Draw only shoulders, arms, and torso (not face elements from pose)
    // We filter pose landmark indices to keep it neat
    const filteredConnections = POSE_CONNECTIONS.filter(([start, end]) => {
      // Exclude face landmarks (0-10)
      return start > 10 && end > 10;
    });
    
    drawConnectors(canvasCtx, pose, filteredConnections, {color: 'rgba(127, 0, 255, 0.6)', lineWidth: 2});
  }

  // 3. Draw Hands
  if (handL) {
    canvasCtx.strokeStyle = 'rgba(0, 230, 118, 0.6)';
    canvasCtx.shadowColor = '#00e676';
    drawConnectors(canvasCtx, handL, HAND_CONNECTIONS, {color: 'rgba(0, 230, 118, 0.7)', lineWidth: 1.5});
  }
  if (handR) {
    canvasCtx.strokeStyle = 'rgba(0, 230, 118, 0.6)';
    canvasCtx.shadowColor = '#00e676';
    drawConnectors(canvasCtx, handR, HAND_CONNECTIONS, {color: 'rgba(0, 230, 118, 0.7)', lineWidth: 1.5});
  }
  
  // Reset shadows
  canvasCtx.shadowBlur = 0;
}

// Core posture & behavior parser
function analyzePostureAndBehaviors(pose, face, handL, handR) {
  // Key points extraction
  const nose = face[1]; // Face Mesh nose tip
  const forehead = face[10];
  const chin = face[152];
  
  const eyeL = face[33]; // Outer corner left eye
  const eyeR = face[263]; // Outer corner right eye
  
  const shoulderL = pose[11];
  const shoulderR = pose[12];
  
  const shouldersMid = {
    x: (shoulderL.x + shoulderR.x) / 2,
    y: (shoulderL.y + shoulderR.y) / 2,
    z: (shoulderL.z + shoulderR.z) / 2
  };

  const currentEyeDistance = Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y);

  /* ------------------------------------------------------------------------
     A. METRIC 1: Monitor Distance (cm)
     ------------------------------------------------------------------------ */
  // Estimate distance using inverse eye distance scaling
  // Calibrated baseline eyeDistance corresponds to ~60cm (standard distance)
  const distanceCm = Math.round(60 * (calibratedData.eyeDistance / currentEyeDistance));
  updateMetricBar('distance', distanceCm, 30, 90, `${distanceCm} cm`);

  /* ------------------------------------------------------------------------
     B. METRIC 2: Forward Head / Turtle Neck Index
     ------------------------------------------------------------------------ */
  // Under forward head posture:
  // 1. Head scale (currentEyeDistance / baseline) increases (head comes closer).
  // 2. Nose shifts down relative to shoulders (vertical distance decreases).
  const headScale = currentEyeDistance / calibratedData.eyeDistance;
  const currentNoseToShoulderVert = shouldersMid.y - nose.y;
  const vertRatio = currentNoseToShoulderVert / calibratedData.noseToShoulderVert;
  
  // Index formula: standard is 50%. Leaning forward raises it, leaning back lowers it.
  let turtleIndex = Math.round(((headScale - vertRatio) * 100) + 50);
  turtleIndex = Math.max(0, Math.min(100, turtleIndex));
  updateMetricBar('turtle', turtleIndex, 65, 80);

  /* ------------------------------------------------------------------------
     C. METRIC 3: Spine Slump (허리 굽음)
     ------------------------------------------------------------------------ */
  // Slouching/slumping causes the shoulders to drop lower in the camera frame
  // We compare vertical displacement of the shoulders relative to baseline, scaled by eye distance
  const shoulderDrop = (shouldersMid.y - calibratedData.shouldersMidY) / calibratedData.eyeDistance;
  
  // Index formula: normal is 50%. Dropping shoulders increases slouchIndex.
  let slouchIndex = Math.round((shoulderDrop * 150) + 50);
  slouchIndex = Math.max(0, Math.min(100, slouchIndex));
  updateMetricBar('slouch', slouchIndex, 70, 80);

  /* ------------------------------------------------------------------------
     D. METRIC 4: Head Droop (고개 숙임)
     ------------------------------------------------------------------------ */
  // Head pitch: ratio of forehead-to-nose vs nose-to-chin distance
  const upperFace = Math.hypot(nose.x - forehead.x, nose.y - forehead.y);
  const lowerFace = Math.hypot(chin.x - nose.x, chin.y - nose.y);
  const pitchRatio = upperFace / lowerFace;
  
  // Looking down increases pitch ratio.
  const droopPercent = Math.max(0, Math.min(100, Math.round(((pitchRatio - calibratedData.pitchRatio) / calibratedData.pitchRatio) * 150 + 50)));
  const droopAngle = Math.max(0, Math.round((pitchRatio - calibratedData.pitchRatio) * 45)); // Approximation in degrees
  updateMetricBar('droop', droopPercent, 70, 85, `${droopAngle}°`);

  /* ------------------------------------------------------------------------
     E. METRIC 5: Shoulder Symmetry
     ------------------------------------------------------------------------ */
  // Angle of shoulders relative to horizontal plane
  const dy = shoulderR.y - shoulderL.y;
  const dx = shoulderR.x - shoulderL.x;
  const shoulderAngleRad = Math.atan2(dy, dx);
  const shoulderAngleDeg = Math.abs(shoulderAngleRad * (180 / Math.PI));
  
  // Normalize: 8 degrees tilt corresponds to 100% asymmetric
  const symmetryIndex = Math.min(100, Math.round((shoulderAngleDeg / 8) * 100));
  updateMetricBar('symmetry', symmetryIndex, 45, 75);

  /* ------------------------------------------------------------------------
     F. POSTURE PERSISTENCE ALERTS
     ------------------------------------------------------------------------ */
  const now = Date.now();
  let hasCriticalBadPosture = false;

  // Check Turtle Neck Alert
  if (turtleIndex > 75) {
    triggerPersistenceCheck('turtle', now);
  } else {
    resetPersistenceCheck('turtle');
  }

  // Check Slouch Alert
  if (slouchIndex > 80) {
    triggerPersistenceCheck('slouch', now);
  } else {
    resetPersistenceCheck('slouch');
  }

  // Check Droop Alert
  if (droopPercent > 80) {
    triggerPersistenceCheck('droop', now);
  } else {
    resetPersistenceCheck('droop');
  }

  // Check if any posture alert has fired
  if (postureStates.turtle.active || postureStates.slouch.active || postureStates.droop.active) {
    hasCriticalBadPosture = true;
    document.getElementById('webcam-card').classList.add('warning-glow');
    
    // Play alert audio once in a while
    if (now - lastTriggers.postureAlert > 8000) { // minimum 8s interval
      playWarningSound();
      lastTriggers.postureAlert = now;
      
      let alertMsg = "";
      if (postureStates.turtle.active) alertMsg = "거북목 자세 감지! 목을 뒤로 당기세요.";
      else if (postureStates.slouch.active) alertMsg = "구부정한 허리 감지! 척추를 정렬하세요.";
      else if (postureStates.droop.active) alertMsg = "고개 숙임 감지! 모니터를 바라보세요.";
      
      logBehaviorEvent('alert', alertMsg);
      updateWorstPostureType();
    }
  } else {
    document.getElementById('webcam-card').classList.remove('warning-glow');
  }

  /* ------------------------------------------------------------------------
     G. BEHAVIOR DETECTION 1: Yawning (하품)
     ------------------------------------------------------------------------ */
  // Mouth Aspect Ratio (MAR): distance between inner lips / mouth width
  const lipUpper = face[13];
  const lipLower = face[14];
  const mouthL = face[61];
  const mouthR = face[291];
  
  const mouthOpenDist = Math.hypot(lipUpper.x - lipLower.x, lipUpper.y - lipLower.y);
  const mouthWidth = Math.hypot(mouthL.x - mouthR.x, mouthL.y - mouthR.y);
  const mar = mouthOpenDist / mouthWidth;

  if (mar > 0.58) {
    yawnFrames++;
    if (yawnFrames >= YAWN_FRAME_THRESHOLD && !activeBehaviors.yawn) {
      if (now - lastTriggers.yawn > 10000) { // 10s cooldown
        triggerBehavior('yawn', '하품 감지 - 산소 결핍으로 인한 뇌 세포 에너지 절약 신호');
        lastTriggers.yawn = now;
      }
    }
  } else {
    yawnFrames = 0;
    activeBehaviors.yawn = false;
    document.getElementById('count-yawn').classList.remove('triggered');
  }

  /* ------------------------------------------------------------------------
     H. BEHAVIOR DETECTION 2: Chin Leaning (턱 괴기)
     ------------------------------------------------------------------------ */
  // Hand landmark close to chin tip (landmark 152)
  let isChinLeaningNow = false;
  if (handL || handR) {
    const hands = [handL, handR].filter(h => h !== undefined);
    for (let hand of hands) {
      // Check distance of wrist (0), fingertips (8, 12, 16) to chin (152)
      const keyHandPoints = [hand[0], hand[4], hand[8], hand[12], hand[20]];
      for (let pt of keyHandPoints) {
        const d = Math.hypot(pt.x - chin.x, pt.y - chin.y);
        if (d < 0.05) {
          isChinLeaningNow = true;
          break;
        }
      }
    }
  }

  if (isChinLeaningNow) {
    if (!activeBehaviors.chin && now - lastTriggers.chin > 6000) {
      triggerBehavior('chin', '턱 괴기 감지 - 경추 압박 및 미오신 크로스브리지 ATP 고갈 방지 본능');
      lastTriggers.chin = now;
    }
    activeBehaviors.chin = true;
  } else {
    activeBehaviors.chin = false;
    document.getElementById('count-chin').classList.remove('triggered');
  }

  /* ------------------------------------------------------------------------
     I. BEHAVIOR DETECTION 3: Hair Touching (머리 만지기)
     ------------------------------------------------------------------------ */
  // Hand landmark close to forehead (10) or top head sides (109, 338)
  let isHairTouchingNow = false;
  const foreheadTop = face[10];
  const templeL = face[109];
  const templeR = face[338];
  
  if (handL || handR) {
    const hands = [handL, handR].filter(h => h !== undefined);
    for (let hand of hands) {
      const keyHandPoints = [hand[8], hand[12], hand[16], hand[20]];
      for (let pt of keyHandPoints) {
        const dForehead = Math.hypot(pt.x - foreheadTop.x, pt.y - foreheadTop.y);
        const dTempleL = Math.hypot(pt.x - templeL.x, pt.y - templeL.y);
        const dTempleR = Math.hypot(pt.x - templeR.x, pt.y - templeR.y);
        
        if (dForehead < 0.06 || dTempleL < 0.06 || dTempleR < 0.06) {
          isHairTouchingNow = true;
          break;
        }
      }
    }
  }

  if (isHairTouchingNow) {
    if (!activeBehaviors.hair && now - lastTriggers.hair > 6000) {
      triggerBehavior('hair', '머리 만지기 감지 - 시냅스 피로 완화를 위한 체성 감각 역치 보상 신호');
      lastTriggers.hair = now;
    }
    activeBehaviors.hair = true;
  } else {
    activeBehaviors.hair = false;
    document.getElementById('count-hair').classList.remove('triggered');
  }

  /* ------------------------------------------------------------------------
     J. BEHAVIOR DETECTION 4: Body Squirming (몸 비틀기)
     ------------------------------------------------------------------------ */
  // Track movement of shoulder midpoint over a 5s rolling window
  motionHistory.push({ x: shouldersMid.x, y: shouldersMid.y, time: now });
  // Clean history older than 5s
  motionHistory = motionHistory.filter(pt => now - pt.time <= MOTION_WINDOW_MS);

  if (motionHistory.length > 20) {
    const xVals = motionHistory.map(pt => pt.x);
    const yVals = motionHistory.map(pt => pt.y);
    
    const meanX = xVals.reduce((a, b) => a + b, 0) / xVals.length;
    const meanY = yVals.reduce((a, b) => a + b, 0) / yVals.length;
    
    // Variance calculation
    const varX = xVals.reduce((a, b) => a + Math.pow(b - meanX, 2), 0) / xVals.length;
    const varY = yVals.reduce((a, b) => a + Math.pow(b - meanY, 2), 0) / yVals.length;
    
    const stdDev = Math.sqrt(varX + varY);
    
    // Threshold: standard deviation of 0.012 in 5s indicates significant squirming
    if (stdDev > 0.013) {
      if (!activeBehaviors.squirm && now - lastTriggers.squirm > 8000) {
        triggerBehavior('squirm', '의자에서 몸 비틀기 감지 - 산소 결핍에 의한 젖산 축적 및 효소 입체구조 복구 신호');
        lastTriggers.squirm = now;
      }
      activeBehaviors.squirm = true;
    } else {
      activeBehaviors.squirm = false;
      document.getElementById('count-squirm').classList.remove('triggered');
    }
  }

  /* ------------------------------------------------------------------------
     K. BEHAVIOR DETECTION 5: Eye Wandering (시선 분산)
     ------------------------------------------------------------------------ */
  // Track head turn yaw: ratio of nose-to-left-ear vs nose-to-right-ear
  const earL = face[234] || face[127]; // Approx left side of face
  const earR = face[454] || face[356]; // Approx right side of face
  
  let isEyeWanderingNow = false;
  if (earL && earR) {
    const distNoseL = Math.hypot(nose.x - earL.x, nose.y - earL.y);
    const distNoseR = Math.hypot(nose.x - earR.x, nose.y - earR.y);
    const yawRatio = distNoseL / distNoseR;

    // Normal yaw ratio is ~1.0. Deviation > 35% indicates looking away
    if (yawRatio < 0.65 || yawRatio > 1.55) {
      isEyeWanderingNow = true;
    }
  }

  if (isEyeWanderingNow) {
    if (!activeBehaviors.wander && now - lastTriggers.wander > 7000) {
      triggerBehavior('wander', '시선 분산 감지 - 뇌 세포 ATP 소모 차단을 위한 시각 자극 차단 기전');
      lastTriggers.wander = now;
    }
    activeBehaviors.wander = true;
  } else {
    activeBehaviors.wander = false;
    document.getElementById('count-wander').classList.remove('triggered');
  }

  /* ------------------------------------------------------------------------
     L. REAL-TIME FOCUS SCORING
     ------------------------------------------------------------------------ */
  calculateFocusScore(turtleIndex, slouchIndex, droopPercent, isEyeWanderingNow, hasCriticalBadPosture);
}

// Update specific gauge bars
function updateMetricBar(metricId, val, warnThreshold, badThreshold, customText = null) {
  const container = document.getElementById(`metric-${metricId}`);
  if (!container) return;

  const bar = container.querySelector('.metric-bar');
  const valueText = container.querySelector('.metric-value');
  const statusText = container.querySelector('.metric-status');

  // Set width
  bar.style.width = `${val}%`;

  // Set text
  if (customText) {
    valueText.innerText = customText;
  } else {
    valueText.innerText = `${val}%`;
  }

  // Set colors based on thresholds
  container.classList.remove('status-normal', 'status-warning', 'status-bad');
  if (val >= badThreshold) {
    container.classList.add('status-bad');
    statusText.innerText = '경고';
  } else if (val >= warnThreshold) {
    container.classList.add('status-warning');
    statusText.innerText = '주의';
  } else {
    container.classList.add('status-normal');
    statusText.innerText = '정상';
  }
}

// Handle time persistence for poor postures to avoid instant jitter alerts
function triggerPersistenceCheck(postureKey, currentTime) {
  const state = postureStates[postureKey];
  if (!state.active) {
    if (state.startTime === null) {
      state.startTime = currentTime;
    } else if (currentTime - state.startTime >= state.thresholdTime) {
      state.active = true;
    }
  }
}

function resetPersistenceCheck(postureKey) {
  postureStates[postureKey].active = false;
  postureStates[postureKey].startTime = null;
}

// Action triggers for bad behaviors
function triggerBehavior(type, logMsg) {
  behaviorCounters[type]++;
  
  // Update UI counter
  const box = document.getElementById(`count-${type}`);
  box.querySelector('.counter-num').innerText = behaviorCounters[type];
  box.classList.add('triggered');
  
  // Log event
  logBehaviorEvent(type, logMsg);
  
  // Auto-switch Life Science II tabs to corresponding concept
  switchBiolabTabByBehavior(type);
}

// Switch tabs automatically to explain the behavior biologically
function switchBiolabTabByBehavior(type) {
  let tabId = 'tab-respiration';
  if (type === 'squirm') tabId = 'tab-lactic';
  else if (type === 'chin' || type === 'hair') tabId = 'tab-synapse';
  else if (type === 'yawn' || type === 'wander') tabId = 'tab-respiration';

  const tabBtn = document.querySelector(`.tab-btn[data-tab="${tabId}"]`);
  if (tabBtn) tabBtn.click();
}

function logBehaviorEvent(type, message) {
  // Reveal biolab card on first behavior detection (ignoring system logs)
  const biolabCard = document.querySelector('.card-biolab');
  if (biolabCard && biolabCard.classList.contains('hidden') && type !== 'system') {
    biolabCard.classList.remove('hidden');
    biolabCard.classList.add('reveal-animation');
  }

  const timeline = document.getElementById('timeline-list');
  const emptyMsg = timeline.querySelector('.timeline-empty');
  if (emptyMsg) emptyMsg.remove();

  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

  const logEl = document.createElement('div');
  logEl.className = `timeline-log log-${type}`;
  logEl.innerHTML = `
    <span class="timeline-time">[${timeStr}]</span>
    <span class="timeline-msg">${message}</span>
  `;

  timeline.insertBefore(logEl, timeline.firstChild);

  // Limit timeline to 40 entries
  if (timeline.children.length > 40) {
    timeline.removeChild(timeline.lastChild);
  }
}

/* ==========================================================================
   4. Calibration Engine
   ========================================================================== */

function startCalibration() {
  if (isCalibrating) return;
  
  const overlay = document.getElementById('calibration-overlay');
  const countdownEl = overlay.querySelector('.calibration-countdown');
  const btnCalibrate = document.getElementById('btn-calibrate');
  
  isCalibrating = true;
  calibrationFrames = [];
  calibrationCountdown = 3;
  
  btnCalibrate.disabled = true;
  overlay.classList.remove('hidden');
  countdownEl.innerText = calibrationCountdown;

  playSystemTone(523.25, 'sine', 0.15); // C5 tone

  // Countdown timer
  const interval = setInterval(() => {
    calibrationCountdown--;
    if (calibrationCountdown > 0) {
      countdownEl.innerText = calibrationCountdown;
      playSystemTone(523.25, 'sine', 0.15);
    } else {
      clearInterval(interval);
      // Run baseline extraction
      finishCalibration();
    }
  }, 1000);
}

function finishCalibration() {
  const overlay = document.getElementById('calibration-overlay');
  const btnCalibrate = document.getElementById('btn-calibrate');
  const btnStartStretch = document.getElementById('btn-start-stretch');
  
  overlay.classList.add('hidden');
  isCalibrating = false;
  btnCalibrate.disabled = false;
  
  if (calibrationFrames.length < 5) {
    alert("보정 실패: 충분한 영상 프레임을 획득하지 못했습니다. 카메라 위치를 확인해주세요.");
    return;
  }

  // Calculate averages
  let sumEyeDist = 0;
  let sumShouldersMidY = 0;
  let sumShoulderWidth = 0;
  let sumNoseToShoulderVert = 0;
  let sumPitchRatio = 0;
  
  calibrationFrames.forEach(f => {
    const nose = f.face[1];
    const forehead = f.face[10];
    const chin = f.face[152];
    const eyeL = f.face[33];
    const eyeR = f.face[263];
    const shoulderL = f.pose[11];
    const shoulderR = f.pose[12];
    
    const shouldersMid = {
      x: (shoulderL.x + shoulderR.x) / 2,
      y: (shoulderL.y + shoulderR.y) / 2
    };

    sumEyeDist += Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y);
    sumShouldersMidY += shouldersMid.y;
    sumShoulderWidth += Math.hypot(shoulderL.x - shoulderR.x, shoulderL.y - shoulderR.y);
    sumNoseToShoulderVert += (shouldersMid.y - nose.y);

    const upperFace = Math.hypot(nose.x - forehead.x, nose.y - forehead.y);
    const lowerFace = Math.hypot(chin.x - nose.x, chin.y - nose.y);
    sumPitchRatio += upperFace / lowerFace;
  });

  const len = calibrationFrames.length;
  calibratedData = {
    eyeDistance: sumEyeDist / len,
    shouldersMidY: sumShouldersMidY / len,
    shoulderWidth: sumShoulderWidth / len,
    noseToShoulderVert: sumNoseToShoulderVert / len,
    pitchRatio: sumPitchRatio / len
  };

  isCalibrated = true;
  btnStartStretch.disabled = false;
  
  // Play positive arpeggio (C5 - E5 - G5 - C6)
  playSuccessArpeggio();

  logBehaviorEvent('system', '자세 영점 기준값(Calibration)이 정상 저장되었습니다. 모니터링이 시작됩니다.');

  // Set default metric elements
  const distanceBar = document.getElementById('metric-distance');
  distanceBar.querySelector('.metric-status').innerText = '정상';
}

/* ==========================================================================
   5. Focus Scoring Logic & Chart.js Visualizations
   ========================================================================== */

function calculateFocusScore(turtleIndex, slouchIndex, droopPercent, eyeWandering, hasBadPosture) {
  // Focus logic: base is current score.
  // Apply penalties for bad metrics
  let penalty = 0;
  
  if (turtleIndex > 75) penalty += 5;
  if (slouchIndex > 80) penalty += 6;
  if (droopPercent > 80) penalty += 4;
  if (eyeWandering) penalty += 12;
  
  // Action behaviors active
  if (activeBehaviors.yawn) penalty += 18;
  if (activeBehaviors.chin) penalty += 8;
  if (activeBehaviors.hair) penalty += 5;
  if (activeBehaviors.squirm) penalty += 8;

  if (penalty > 0) {
    focusScore -= (penalty * 0.05); // slow drop
  } else {
    focusScore += 0.2; // slow recover
  }

  focusScore = Math.max(10, Math.min(100, focusScore));
  const roundedFocus = Math.round(focusScore);

  // Update UI Elements
  const focusValEl = document.getElementById('focus-score-value');
  const badge = document.getElementById('focus-status-badge');
  
  focusValEl.innerText = roundedFocus;
  
  // Set badge status classes
  badge.className = 'focus-status-badge';
  if (roundedFocus >= 80) {
    badge.classList.add('status-good');
    badge.innerText = '매우 집중';
  } else if (roundedFocus >= 65) {
    badge.classList.add('status-stable');
    badge.innerText = '집중 유지';
  } else if (roundedFocus >= 45) {
    badge.classList.add('status-fatigue');
    badge.innerText = '인지 피로';
  } else {
    badge.classList.add('status-exhausted');
    badge.innerText = '집중력 고갈';
  }
}

function initFocusChart() {
  const ctx = document.getElementById('focus-chart').getContext('2d');
  
  // Create cyber gradient background
  const gradient = ctx.createLinearGradient(0, 0, 0, 180);
  gradient.addColorStop(0, 'rgba(127, 0, 255, 0.4)');
  gradient.addColorStop(1, 'rgba(0, 242, 254, 0.0)');

  // Preset fake empty values to initialize the line beautifully
  for (let i = 0; i < 20; i++) {
    focusHistory.push(null);
    focusLabels.push('');
  }

  focusChartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels: focusLabels,
      datasets: [{
        label: 'Bio-Focus 지수',
        data: focusHistory,
        borderColor: '#00f2fe',
        borderWidth: 2.5,
        pointBackgroundColor: '#fff',
        pointBorderColor: '#7f00ff',
        pointHoverRadius: 6,
        tension: 0.4,
        fill: true,
        backgroundColor: gradient
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { display: false }
        },
        y: {
          min: 0,
          max: 100,
          grid: {
            color: 'rgba(255, 255, 255, 0.04)'
          },
          ticks: {
            color: '#64748b',
            font: { family: 'Outfit', size: 10 }
          }
        }
      },
      animations: {
        y: { duration: 200 }
      }
    }
  });

  // Chart values logger loop (every 2 seconds)
  setInterval(() => {
    if (!isCalibrated) return;
    
    const now = new Date();
    const timeLabel = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    
    focusHistory.push(Math.round(focusScore));
    focusLabels.push(timeLabel);
    
    if (focusHistory.length > 25) {
      focusHistory.shift();
      focusLabels.shift();
    }
    
    focusChartInstance.update();
  }, 2000);
}

/* ==========================================================================
   6. Audio Alert System (Web Audio API Synthesizer)
   ========================================================================== */

function initAudioContext() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
}

// Plays a simple sine/triangle tone dynamically (avoids CORS & file loading issues)
function playSystemTone(freq, type, duration) {
  try {
    initAudioContext();
    
    const osc = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();
    
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    
    // Envelope for click-free audio transitions
    gainNode.gain.setValueAtTime(0.01, audioCtx.currentTime);
    gainNode.gain.linearRampToValueAtTime(0.12, audioCtx.currentTime + 0.05);
    gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    
    osc.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  } catch (err) {
    console.error("Audio synthesis blocked/failed:", err);
  }
}

// Cybersecurity warning sound (sawtooth or triangle alert beep)
function playWarningSound() {
  try {
    initAudioContext();
    const time = audioCtx.currentTime;
    
    // Low double beep: 350Hz -> 250Hz
    const osc1 = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(380, time);
    osc1.frequency.setValueAtTime(300, time + 0.12);
    
    gainNode.gain.setValueAtTime(0.15, time);
    gainNode.gain.exponentialRampToValueAtTime(0.001, time + 0.35);
    
    osc1.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    osc1.start();
    osc1.stop(time + 0.38);
  } catch (err) {
    console.warn("Audio warning blocked:", err);
  }
}

// Satisfying bio-success chime
function playSuccessArpeggio() {
  try {
    initAudioContext();
    const baseTime = audioCtx.currentTime;
    
    const notes = [523.25, 659.25, 783.99, 1046.50]; // C5, E5, G5, C6 pentatonic
    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, baseTime + idx * 0.08);
      
      const noteStart = baseTime + idx * 0.08;
      gainNode.gain.setValueAtTime(0.01, noteStart);
      gainNode.gain.linearRampToValueAtTime(0.08, noteStart + 0.02);
      gainNode.gain.exponentialRampToValueAtTime(0.001, noteStart + 0.6);
      
      osc.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      osc.start(noteStart);
      osc.stop(noteStart + 0.65);
    });
  } catch (err) {
    console.log("Success arpeggio blocked:", err);
  }
}

/* ==========================================================================
   7. Stretching Assistant (Interface & Timers)
   ========================================================================== */

function updateWorstPostureType() {
  // Figure out the worst metric to offer custom stretching
  const tVal = parseInt(document.getElementById('val-turtle').innerText);
  const sVal = parseInt(document.getElementById('val-slouch').innerText);
  const dVal = parseInt(document.getElementById('val-droop').innerText);

  const maxVal = Math.max(tVal, sVal, dVal);
  if (maxVal === tVal) worstPostureType = 'neck';
  else if (maxVal === sVal) worstPostureType = 'spine';
  else worstPostureType = 'head';

  const titleEl = document.getElementById('stretch-title');
  const descEl = document.getElementById('stretch-desc');

  if (worstPostureType === 'neck') {
    titleEl.innerText = "경판상근 & 목 후면 이완 스트레칭";
    descEl.innerText = "허리를 펴고 앉아 깍지 낀 손으로 뒤통수를 가볍게 누르며 턱이 쇄골에 닿도록 고개를 숙이세요.";
  } else if (worstPostureType === 'spine') {
    titleEl.innerText = "척추 흉추 기립근 활성 스트레칭";
    descEl.innerText = "가슴을 활짝 펴고 양 팔꿈치를 등 뒤로 당겨 날개뼈(견갑골)가 마주 닿는 자극을 느끼며 5초간 멈춥니다.";
  } else {
    titleEl.innerText = "상부 승모근 사선 이완 스트레칭";
    descEl.innerText = "오른손을 머리 위로 올려 왼쪽 정수리를 짚고, 대각선 오른쪽 방향으로 지긋이 45도 숙여 당겨줍니다.";
  }
}

function startStretchingGuide() {
  if (isStretching) return;
  
  isStretching = true;
  stretchTimer = 15;
  
  const btnStartStretch = document.getElementById('btn-start-stretch');
  const coachStatus = document.getElementById('stretch-status');
  const timerText = document.getElementById('stretch-timer-text');
  const progressRing = document.getElementById('stretch-timer-ring');
  const stretchCard = document.querySelector('.card-stretch');
  
  // Highlight stretching UI
  btnStartStretch.disabled = true;
  coachStatus.innerText = '코칭 진행 중';
  coachStatus.className = 'badge badge-accent';
  stretchCard.classList.add('stretching-active');
  
  // Show arrows in SVG based on stretching type
  document.getElementById('stretch-arrow-left').classList.remove('hidden');
  document.getElementById('stretch-arrow-right').classList.remove('hidden');

  playSystemTone(783.99, 'sine', 0.4); // G5 starting tone
  
  // Update circular ring offset (dasharray 213.6 for circumference)
  const ringCircumference = 213.6;
  progressRing.style.strokeDashoffset = 0;

  stretchInterval = setInterval(() => {
    stretchTimer--;
    timerText.innerText = `${stretchTimer}s`;
    
    // Calculate progress offset
    const offset = ringCircumference - (stretchTimer / 15) * ringCircumference;
    progressRing.style.strokeDashoffset = offset;

    // Tick sound
    if (stretchTimer > 0) {
      playSystemTone(880, 'sine', 0.04);
    } else {
      // Completed!
      clearInterval(stretchInterval);
      
      btnStartStretch.disabled = false;
      coachStatus.innerText = '완료';
      coachStatus.className = 'badge badge-normal';
      timerText.innerText = '--s';
      progressRing.style.strokeDashoffset = ringCircumference;
      stretchCard.classList.remove('stretching-active');
      
      document.getElementById('stretch-arrow-left').classList.add('hidden');
      document.getElementById('stretch-arrow-right').classList.add('hidden');
      
      playSuccessArpeggio();
      isStretching = false;
      
      // Focus score bump after a good stretch (oxygen returned!)
      focusScore = Math.min(100, focusScore + 15);
      logBehaviorEvent('squirm', '스트레칭 완성! 대사 흐름 및 산소 공급량이 회복되어 Bio-Focus도가 향상되었습니다.');
    }
  }, 1000);
}
