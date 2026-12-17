// MediaPipe が返す「顔の向きの行列」から、角度（ラジアン）を取り出します。
//
// 行列はカメラから見た座標（x: カメラから見て右、y: 上、z: カメラの方）で表されていて、
// 正面を向いたときに回転なし（0）になります。ここで取り出す角度の意味は：
//   yaw   + … 本人が「自分の左」を向いた
//   pitch + … 本人が下を向いた
//   roll  + … 本人が「自分の左」に首をかしげた
// （カメラの映像は鏡に映したように反転していない前提）

import { Euler, Matrix4, Quaternion, Vector3 } from 'three';

export interface HeadAngles {
  yaw: number;
  pitch: number;
  roll: number;
}

const m = new Matrix4();
const pos = new Vector3();
const quat = new Quaternion();
const scl = new Vector3();
const e = new Euler();

export function matrixToAngles(matrix: number[]): HeadAngles {
  m.fromArray(matrix); // MediaPipe の行列は列優先なので fromArray でそのまま読める
  m.decompose(pos, quat, scl); // 拡大・縮小が混ざっていても回転だけを取り出す
  e.setFromQuaternion(quat, 'YXZ');
  // z 軸回りの + 回転は「頭のてっぺんがカメラから見て左（＝本人の右）へ倒れる」なので符号を反転する
  return { yaw: e.y, pitch: e.x, roll: -e.z };
}

export const RAD2DEG = 180 / Math.PI;
