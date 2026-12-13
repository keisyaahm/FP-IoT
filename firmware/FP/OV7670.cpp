#include "OV7670.h"
#include "XClk.h"
#include "Log.h"

OV7670::OV7670(Mode m, const int SIOD, const int SIOC, const int VSYNC, const int HREF, const int XCLK, const int PCLK, const int D0, const int D1, const int D2, const int D3, const int D4, const int D5, const int D6, const int D7)
  :i2c(SIOD, SIOC), vsyncDetected(false), lastPid(0), lastCom7(0), lastCom14(0), lastCom15(0)
{
  ClockEnable(XCLK, 10000000); //base is 80MHz
  delay(50); // Allow OV7670 core & PLL to wake before VSYNC/SCCB writes
  
  DEBUG_PRINT("Waiting for VSYNC...");  
  pinMode(VSYNC, INPUT);
  vsyncDetected = false;
  unsigned long vsyncStart = millis();
  bool sawHigh = false;
  while ((millis() - vsyncStart) < 1500)
  {
    if (digitalRead(VSYNC)) { sawHigh = true; break; }
    delay(1);
  }
  if (sawHigh)
  {
    unsigned long fallStart = millis();
    while ((millis() - fallStart) < 1500)
    {
      if (!digitalRead(VSYNC)) { vsyncDetected = true; break; }
      delay(1);
    }
  }
  DEBUG_PRINTLN(vsyncDetected ? " done" : " timeout");

  autoDetectSCCB();
  mode = m;
  switch(mode)
  {
    case VGA_RGB565:
    xres = 640;
    yres = 480;
    break;
    case QVGA_RGB565:
    xres = 320;
    yres = 240;
    break;
    case QQVGA_RGB565:
    xres = 160;
    yres = 120;
    QQVGARGB565();
    break;
    case QQQVGA_RGB565:
    xres = 80;
    yres = 60;
    QQQVGARGB565();    
    break;
    default:
    xres = 0;
    yres = 0;
  }
  //testImage();
  I2SCamera::setVsyncWorking(vsyncDetected);
  I2SCamera::init(xres, yres, VSYNC, HREF, XCLK, PCLK, D0, D1, D2, D3, D4, D5, D6, D7);
}

void OV7670::testImage()
{
  i2c.writeRegister(ADDR, 0x71, 0x35 | 0x80);
}
  
void OV7670::saturation(int s)  //-2 to 2
{
  //color matrix values
  i2c.writeRegister(ADDR, 0x4f, 0x80 + 0x20 * s);
  i2c.writeRegister(ADDR, 0x50, 0x80 + 0x20 * s);
  i2c.writeRegister(ADDR, 0x51, 0x00);
  i2c.writeRegister(ADDR, 0x52, 0x22 + (0x11 * s) / 2);
  i2c.writeRegister(ADDR, 0x53, 0x5e + (0x2f * s) / 2);
  i2c.writeRegister(ADDR, 0x54, 0x80 + 0x20 * s);
  i2c.writeRegister(ADDR, 0x58, 0x9e);  //matrix signs
}

void OV7670::frameControl(int hStart, int hStop, int vStart, int vStop)
{
  i2c.writeRegister(ADDR, REG_HSTART, hStart >> 3);
  i2c.writeRegister(ADDR, REG_HSTOP,  hStop >> 3);
  i2c.writeRegister(ADDR, REG_HREF, ((hStop & 0b111) << 3) | (hStart & 0b111));

  i2c.writeRegister(ADDR, REG_VSTART, vStart >> 2);
  i2c.writeRegister(ADDR, REG_VSTOP, vStop >> 2);
  i2c.writeRegister(ADDR, REG_VREF, ((vStop & 0b11) << 2) | (vStart & 0b11));
}

void OV7670::QQQVGA()
{
    i2c.writeRegister(ADDR, REG_COM3, 0x04);  //DCW enable
    i2c.writeRegister(ADDR, REG_COM14, 0x1b); //pixel clock divided by 4, manual scaling enable, DCW and PCLK controlled by register
    i2c.writeRegister(ADDR, REG_SCALING_XSC, 0x3a);
    i2c.writeRegister(ADDR, REG_SCALING_YSC, 0x35);
    i2c.writeRegister(ADDR, REG_SCALING_DCWCTR, 0x33); //downsample by 8
    i2c.writeRegister(ADDR, REG_SCALING_PCLK_DIV, 0xf3); //pixel clock divided by 8
    i2c.writeRegister(ADDR, REG_SCALING_PCLK_DELAY, 0x02);
}

void OV7670::QQVGA()
{
  //160x120 (1/4)
  //i2c.writeRegister(ADDR, REG_CLKRC, 0x01);
  i2c.writeRegister(ADDR, REG_COM3, 0x04);  //DCW enable
  
  i2c.writeRegister(ADDR, REG_COM14, 0x1a); //pixel clock divided by 4, manual scaling enable, DCW and PCLK controlled by register
  i2c.writeRegister(ADDR, REG_SCALING_XSC, 0x3a);
  i2c.writeRegister(ADDR, REG_SCALING_YSC, 0x35);
  
  i2c.writeRegister(ADDR, REG_SCALING_DCWCTR, 0x22); //downsample by 4
  i2c.writeRegister(ADDR, REG_SCALING_PCLK_DIV, 0xf2); //pixel clock divided by 4
  i2c.writeRegister(ADDR, REG_SCALING_PCLK_DELAY, 0x02);
}
  
void OV7670::QQVGARGB565()
{
  i2c.writeRegister(ADDR, REG_COM7, 0b10000000);  //all registers default
  delay(30);
      
  i2c.writeRegister(ADDR, REG_CLKRC, 0b10000000); //double clock
  i2c.writeRegister(ADDR, REG_COM11, 0b1000 | 0b10); //enable auto 50/60Hz detect + exposure timing can be less...

  i2c.writeRegister(ADDR, REG_COM7, 0b100); //RGB
  i2c.writeRegister(ADDR, REG_COM15, 0b11000000 | 0b010000); //RGB565

  QQVGA();

  frameControl(196, 52, 8, 488); //no clue why horizontal needs such strange values, vertical works ok
  
  //i2c.writeRegister(ADDR, REG_COM10, 0x02); //VSYNC negative
  //i2c.writeRegister(ADDR, REG_MVFP, 0x2b);  //mirror flip

  i2c.writeRegister(ADDR, 0xb0, 0x84); // Color matrix enable
  saturation(-1);                      // Redam oversaturasi pada objek dekat/terang
  i2c.writeRegister(ADDR, 0x55, 0x00); // BRIGHT: netral
  i2c.writeRegister(ADDR, 0x56, 0x36); // CONTRAS: lembut agar highlight tidak meledak & bayangan tetap terbaca
  i2c.writeRegister(ADDR, REG_COM13, 0x88); // Gamma enable + UV auto-adjust

  // Kurva Gamma S-Curve OmniVision: angkat area gelap (jauh) & tahan area terang (dekat)
  i2c.writeRegister(ADDR, 0x7a, 0x20);
  i2c.writeRegister(ADDR, 0x7b, 0x10);
  i2c.writeRegister(ADDR, 0x7c, 0x1e);
  i2c.writeRegister(ADDR, 0x7d, 0x35);
  i2c.writeRegister(ADDR, 0x7e, 0x5a);
  i2c.writeRegister(ADDR, 0x7f, 0x69);
  i2c.writeRegister(ADDR, 0x80, 0x76);
  i2c.writeRegister(ADDR, 0x81, 0x80);
  i2c.writeRegister(ADDR, 0x82, 0x88);
  i2c.writeRegister(ADDR, 0x83, 0x8f);
  i2c.writeRegister(ADDR, 0x84, 0x96);
  i2c.writeRegister(ADDR, 0x85, 0xa3);
  i2c.writeRegister(ADDR, 0x86, 0xaf);
  i2c.writeRegister(ADDR, 0x87, 0xc4);
  i2c.writeRegister(ADDR, 0x88, 0xd7);
  i2c.writeRegister(ADDR, 0x89, 0xe8);

  // Histogram-based AEC/AGC seimbang (jauh tidak gelap, dekat tidak overexposed)
  i2c.writeRegister(ADDR, REG_AEW, 0x58);    // Batas atas luminance seimbang
  i2c.writeRegister(ADDR, REG_AEB, 0x40);    // Batas bawah luminance seimbang
  i2c.writeRegister(ADDR, REG_VPT, 0x82);    // Rentang operasi fast-AEC
  i2c.writeRegister(ADDR, REG_HAECC1, 0x78);
  i2c.writeRegister(ADDR, REG_HAECC2, 0x68);
  i2c.writeRegister(ADDR, REG_HAECC3, 0xd8);
  i2c.writeRegister(ADDR, REG_HAECC4, 0xd8);
  i2c.writeRegister(ADDR, REG_HAECC5, 0xf0);
  i2c.writeRegister(ADDR, REG_HAECC6, 0x90);
  i2c.writeRegister(ADDR, REG_HAECC7, 0x94);
  i2c.writeRegister(ADDR, REG_COM9, 0x28);   // Batas AGC 8x (cukup terang jauh, aman dekat)
  i2c.writeRegister(ADDR, REG_COM8, 0xe7);   // FASTAEC | AECSTEP | BFILT | AGC | AWB | AEC
  i2c.writeRegister(ADDR, 0x6f, 0x9f);       // Simple AWB
}

void OV7670::QQQVGARGB565()
{
  i2c.writeRegister(ADDR, REG_COM7, 0b10000000);  //all registers default
  delay(30);
      
  i2c.writeRegister(ADDR, REG_CLKRC, 0b10000000); //double clock
  i2c.writeRegister(ADDR, REG_COM11, 0b1000 | 0b10); //enable auto 50/60Hz detect + exposure timing can be less...

  i2c.writeRegister(ADDR, REG_COM7, 0b100); //RGB
  i2c.writeRegister(ADDR, REG_COM15, 0b11000000 | 0b010000); //RGB565

  QQQVGA();
  
  frameControl(196, 52, 8, 488); //no clue why horizontal needs such strange values, vertical works ok
  
  //i2c.writeRegister(ADDR, REG_MVFP, 0x2b);  //mirror flip
   
  i2c.writeRegister(ADDR, 0xb0, 0x84); // Color matrix enable
  saturation(-1);                      // Redam oversaturasi pada objek dekat/terang
  i2c.writeRegister(ADDR, 0x55, 0x00); // BRIGHT: netral
  i2c.writeRegister(ADDR, 0x56, 0x36); // CONTRAS: lembut agar highlight tidak meledak & bayangan tetap terbaca
  i2c.writeRegister(ADDR, REG_COM13, 0x88); // Gamma enable + UV auto-adjust

  // Kurva Gamma S-Curve OmniVision: angkat area gelap (jauh) & tahan area terang (dekat)
  i2c.writeRegister(ADDR, 0x7a, 0x20);
  i2c.writeRegister(ADDR, 0x7b, 0x10);
  i2c.writeRegister(ADDR, 0x7c, 0x1e);
  i2c.writeRegister(ADDR, 0x7d, 0x35);
  i2c.writeRegister(ADDR, 0x7e, 0x5a);
  i2c.writeRegister(ADDR, 0x7f, 0x69);
  i2c.writeRegister(ADDR, 0x80, 0x76);
  i2c.writeRegister(ADDR, 0x81, 0x80);
  i2c.writeRegister(ADDR, 0x82, 0x88);
  i2c.writeRegister(ADDR, 0x83, 0x8f);
  i2c.writeRegister(ADDR, 0x84, 0x96);
  i2c.writeRegister(ADDR, 0x85, 0xa3);
  i2c.writeRegister(ADDR, 0x86, 0xaf);
  i2c.writeRegister(ADDR, 0x87, 0xc4);
  i2c.writeRegister(ADDR, 0x88, 0xd7);
  i2c.writeRegister(ADDR, 0x89, 0xe8);

  // Histogram-based AEC/AGC seimbang (jauh tidak gelap, dekat tidak overexposed)
  i2c.writeRegister(ADDR, REG_AEW, 0x58);    // Batas atas luminance seimbang
  i2c.writeRegister(ADDR, REG_AEB, 0x40);    // Batas bawah luminance seimbang
  i2c.writeRegister(ADDR, REG_VPT, 0x82);    // Rentang operasi fast-AEC
  i2c.writeRegister(ADDR, REG_HAECC1, 0x78);
  i2c.writeRegister(ADDR, REG_HAECC2, 0x68);
  i2c.writeRegister(ADDR, REG_HAECC3, 0xd8);
  i2c.writeRegister(ADDR, REG_HAECC4, 0xd8);
  i2c.writeRegister(ADDR, REG_HAECC5, 0xf0);
  i2c.writeRegister(ADDR, REG_HAECC6, 0x90);
  i2c.writeRegister(ADDR, REG_HAECC7, 0x94);
  i2c.writeRegister(ADDR, REG_COM9, 0x28);   // Batas AGC 8x (cukup terang jauh, aman dekat)
  i2c.writeRegister(ADDR, REG_COM8, 0xe7);   // FASTAEC | AECSTEP | BFILT | AGC | AWB | AEC
  i2c.writeRegister(ADDR, 0x6f, 0x9f);       // Simple AWB
}

bool OV7670::autoDetectSCCB()
{
  unsigned char pid = 0;
  int origSda = i2c.SDA;
  int origScl = i2c.SCL;

  for (int retry = 0; retry < 2; retry++)
  {
    i2c.setPins(origSda, origScl);
    if (readRegister(REG_PID, pid) && pid == 0x76)
    {
      return true;
    }

    // Try swapped default pair first (e.g. SIOD/SIOC swapped on jumper wires)
    i2c.setPins(origScl, origSda);
    if (readRegister(REG_PID, pid) && pid == 0x76)
    {
      return true;
    }
    if (retry == 0) delay(5);
  }

  // Scan free ESP32 GPIOs (avoiding camera data/sync/clock, HC-SR04 5/17, buzzer 18, UART 1/3, flash 6..11)
  const int candidates[] = {21, 22, 16, 15, 13, 14, 2, 12};
  const int n = sizeof(candidates) / sizeof(candidates[0]);
  for (int i = 0; i < n; i++)
  {
    for (int j = 0; j < n; j++)
    {
      if (i == j) continue;
      int sda = candidates[i];
      int scl = candidates[j];
      if ((sda == origSda && scl == origScl) || (sda == origScl && scl == origSda)) continue;
      i2c.setPins(sda, scl);
      if (readRegister(REG_PID, pid) && pid == 0x76)
      {
        return true;
      }
    }
  }

  i2c.setPins(origSda, origScl);
  return false;
}

bool OV7670::checkAndEnsureMode(bool discardWarmup)
{
  unsigned char pid = 0;
  if (!readRegister(REG_PID, pid) || pid != 0x76)
  {
    if (!autoDetectSCCB() || !readRegister(REG_PID, pid) || pid != 0x76)
    {
      lastPid = pid;
      return false;
    }
  }
  lastPid = pid;

  unsigned char expectedCom14 = 0x00;
  if (mode == QQVGA_RGB565)
  {
    expectedCom14 = 0x1a;
  }
  else if (mode == QQQVGA_RGB565)
  {
    expectedCom14 = 0x1b;
  }
  else
  {
    return true;
  }

  unsigned char com7 = 0;
  unsigned char com14 = 0;
  unsigned char com15 = 0;
  bool ok7 = readRegister(REG_COM7, com7);
  bool ok14 = readRegister(REG_COM14, com14);
  bool ok15 = readRegister(REG_COM15, com15);
  lastCom7 = com7;
  lastCom14 = com14;
  lastCom15 = com15;

  if (ok7 && ok14 && ok15 &&
      (com7 & 0x05) == 0x04 &&
      (com14 & 0x1F) == expectedCom14 &&
      (com15 & 0x30) == 0x10)
  {
    return true;
  }

  // Sensor reset (e.g. from power rail dip / Wi-Fi burst): re-apply full register config
  if (mode == QQVGA_RGB565)
  {
    QQVGARGB565();
  }
  else
  {
    QQQVGARGB565();
  }
  delay(30);

  ok7 = readRegister(REG_COM7, com7);
  ok14 = readRegister(REG_COM14, com14);
  ok15 = readRegister(REG_COM15, com15);
  lastCom7 = com7;
  lastCom14 = com14;
  lastCom15 = com15;

  if (!ok7 || !ok14 || !ok15 ||
      (com7 & 0x05) != 0x04 ||
      (com14 & 0x1F) != expectedCom14 ||
      (com15 & 0x30) != 0x10)
  {
    return false;
  }

  if (discardWarmup && frame != 0)
  {
    for (int w = 0; w < 6; w++)
    {
      if (!oneFrame()) break;
    }
  }
  return true;
}
  
