#include "Arduino.h"

class I2C
{
  void inline DELAY()
  {
    delayMicroseconds(8);
  }

  void inline SCLLOW()
  {
    pinMode(SCL, OUTPUT);
    digitalWrite(SCL, 0);
  }

  // SIOC on OV7670 SCCB is a master-only input: push-pull HIGH overcomes jumper capacitance cleanly
  void inline SCLHIGH()
  {
    pinMode(SCL, OUTPUT);
    digitalWrite(SCL, 1);
  }

  void inline CLOCK()
  {
    DELAY();
    SCLHIGH();
    DELAY();
    DELAY();
    SCLLOW();
    DELAY();
  }

  void inline SDALOW()
  {
    pinMode(SDA, OUTPUT);
    digitalWrite(SDA, 0);
  }

  void inline SDAHIGH()
  {
    pinMode(SDA, OUTPUT);
    digitalWrite(SDA, 1);
  }

  void inline SDAPULLUP()
  {
    pinMode(SDA, INPUT_PULLUP);
  }

  void pushByte(unsigned char b)
  {
    for (int i = 0; i < 8; i++)
    {
      if (b & 0x80)
        SDAHIGH();
      else
        SDALOW();
      b <<= 1;
      CLOCK();
    }
  }

  unsigned char pullByte()
  {
    unsigned char b = 0;
    SDAPULLUP();
    for (int i = 0; i < 8; i++)
    {
      b <<= 1;
      DELAY();
      SCLHIGH();
      DELAY();
      if (digitalRead(SDA))
        b |= 1;
      DELAY();
      SCLLOW();
      DELAY();
    }
    return b;
  }

  bool getAck()
  {
    SDAPULLUP();
    DELAY();
    SCLHIGH();
    DELAY();
    int r = digitalRead(SDA);
    DELAY();
    SCLLOW();
    DELAY();
    return r == 0;
  }

  void sendNack()
  {
    SDAPULLUP();
    DELAY();
    SCLHIGH();
    DELAY();
    DELAY();
    SCLLOW();
    DELAY();
  }

  void start()
  {
    SDAPULLUP();
    DELAY();
    SCLHIGH();
    DELAY();
    SDALOW();
    DELAY();
    SCLLOW();
    DELAY();
  }

  void end()
  {
    SDALOW();
    DELAY();
    SCLHIGH();
    DELAY();
    SDAPULLUP();
    DELAY();
  }

  public:
  int SDA;
  int SCL;
  I2C(const int data, const int clock)
  {
    SDA = data;
    SCL = clock;
    pinMode(SDA, INPUT_PULLUP);
    pinMode(SCL, INPUT_PULLUP);
  }

  void setPins(int data, int clock)
  {
    if (SDA >= 0) pinMode(SDA, INPUT);
    if (SCL >= 0) pinMode(SCL, INPUT);
    SDA = data;
    SCL = clock;
    pinMode(SDA, INPUT_PULLUP);
    pinMode(SCL, INPUT_PULLUP);
  }

  bool writeRegister(unsigned char addr, unsigned char reg, unsigned char data)
  {
    for (int attempt = 0; attempt < 3; attempt++)
    {
      start();
      pushByte(addr);
      if (!getAck())
      {
        end();
        delayMicroseconds(20);
        continue;
      }

      pushByte(reg);
      if (!getAck())
      {
        end();
        delayMicroseconds(20);
        continue;
      }

      pushByte(data);
      if (!getAck())
      {
        end();
        delayMicroseconds(20);
        continue;
      }

      end();
      return true;
    }
    return false;
  }

  // OV7670 SCCB requires 2-phase read (STOP between register address write and read phase)
  bool readRegister(unsigned char addr, unsigned char reg, unsigned char &outVal)
  {
    for (int attempt = 0; attempt < 3; attempt++)
    {
      // Phase 1: write slave address + register address
      start();
      pushByte(addr);
      if (!getAck())
      {
        end();
        delayMicroseconds(20);
        continue;
      }

      pushByte(reg);
      if (!getAck())
      {
        end();
        delayMicroseconds(20);
        continue;
      }
      end();

      delayMicroseconds(20);

      // Phase 2: read 1 byte + NACK + STOP
      start();
      pushByte(addr | 0x01);
      if (!getAck())
      {
        end();
        delayMicroseconds(20);
        continue;
      }

      outVal = pullByte();
      sendNack();
      end();
      return true;
    }
    return false;
  }
};
