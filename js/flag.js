// 포글(pogl.com) 빌드인지. config.js를 새로 쓰는 곳(배포 워크플로, 앱 빌드)에서 POGL을 빠뜨려도
// 웹·앱이 깨지지 않게 이름으로 가져오지 않고 통째로 가져와 읽는다.
import * as config from './config.js';

export const POGL = config.POGL === true;
